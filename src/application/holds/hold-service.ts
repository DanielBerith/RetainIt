import { z } from "zod";
import { HoldStatuses, LegalHold, type HoldState } from "../../domain/holds/legal-hold.js";
import { mapPage, type Paged } from "../common/paging.js";
import { object, optionalId, pagingShape, parse, query, text } from "../common/validation.js";
import { found, type AppUnitOfWork, type Tx } from "../repositories.js";
import { recordWith } from "../records/record-service.js";

const applyRequest = object({
  recordId: optionalId(),
  recordTypeId: optionalId(),
  reason: text(LegalHold.ReasonMaxLength),
}).superRefine(({ recordId, recordTypeId }, ctx) => {
  if ((recordId === null) === (recordTypeId === null)) {
    ctx.addIssue({ code: "custom", message: "Give either a record or a record type.", path: ["recordId"] });
  }
});

const releaseRequest = object({ reason: text(LegalHold.ReasonMaxLength) });

const holdQuery = z.object({
  search: query.text(),
  status: query.oneOf(HoldStatuses),
  recordId: query.id(),
  recordTypeId: query.id(),
  ...pagingShape,
});

export interface HoldDto extends Omit<HoldState, "version"> {
  /** The number of the record or the code of the record type. */
  target: string;
  /** Records it keeps from being disposed of. */
  records: number;
}

export class HoldService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  list(input: unknown): Paged<HoldDto> {
    const filter = parse(holdQuery, input);
    return this.#uow.read((tx) => mapPage(tx.holds.list(filter), (hold) => holdDto(tx, hold)));
  }

  get(id: number): HoldDto {
    return this.#uow.read((tx) => holdDto(tx, found(tx.holds.get(id), "Hold", id)));
  }

  /** Puts a record or a whole record type under hold. What was eligible for disposal no longer is. */
  apply(actor: string, input: unknown): Promise<HoldDto> {
    const { recordId, recordTypeId, reason } = parse(applyRequest, input);
    return this.#uow.write(actor, (tx) => {
      if (recordId !== null) {
        const record = recordWith(tx, recordId);
        record.ensureKept();
        record.retain();
      }
      if (recordTypeId !== null) {
        const type = found(tx.recordTypes.get(recordTypeId), "Record type", recordTypeId);
        tx.records.keptOfType(type.id).forEach((record) => record.retain());
      }
      const hold = tx.holds.add(LegalHold.place(tx.holds.count() + 1, { recordId, recordTypeId }, reason, tx.actor, tx.now));
      tx.save();
      return holdDto(tx, hold);
    });
  }

  /** Records become eligible again with the next daily check. */
  release(actor: string, id: number, input: unknown): Promise<HoldDto> {
    const { reason } = parse(releaseRequest, input);
    return this.#uow.write(actor, (tx) => {
      const hold = found(tx.holds.get(id), "Hold", id);
      hold.release(reason, tx.actor, tx.now);
      return holdDto(tx, hold);
    });
  }
}

function holdDto(tx: Tx, hold: LegalHold): HoldDto {
  const { version: _version, ...state } = hold.state;
  const { recordId, recordTypeId, status } = state;
  const isApplied = status === "Applied";
  if (recordId !== null) {
    return { ...state, id: hold.id, target: recordWith(tx, recordId).number, records: isApplied ? 1 : 0 };
  }
  const type = recordTypeId === null ? undefined : tx.recordTypes.get(recordTypeId);
  return { ...state, id: hold.id, target: type?.code ?? "", records: type && isApplied ? tx.records.countKept(type.id) : 0 };
}
