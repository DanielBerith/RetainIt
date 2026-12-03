import { z } from "zod";
import type { Department } from "../../domain/catalog/catalog-item.js";
import type { RecordType } from "../../domain/catalog/record-type.js";
import { dateOf } from "../../domain/common/dates.js";
import { BusinessRuleError } from "../../domain/common/errors.js";
import { holdsOn, type LegalHold } from "../../domain/holds/legal-hold.js";
import { recordHistory, type HistoryEntry } from "../../domain/records/record-history.js";
import { RecordStatuses, RetainedRecord, type RecordState } from "../../domain/records/record.js";
import { toCsv, type CsvColumns } from "../common/csv.js";
import { mapPage, type Paged } from "../common/paging.js";
import { date, id, list, object, optionalDate, optionalText, pagingShape, parse, query, text } from "../common/validation.js";
import { found, type AppUnitOfWork, type Tx } from "../repositories.js";

const recordRequest = object({
  title: text(RetainedRecord.TitleMaxLength),
  departmentId: id(),
  recordTypeId: id(),
  createdOn: date(),
  location: optionalText(RetainedRecord.LocationMaxLength),
});

const batchRequest = object({
  records: list(recordRequest, { min: 1, max: 500, minMessage: "Give at least one record.", noun: "records" }),
});

const closeRequest = object({ event: text(RetainedRecord.EventMaxLength), closedOn: optionalDate() });

const recordQuery = z.object({
  search: query.text(),
  departmentId: query.id(),
  recordTypeId: query.id(),
  status: query.oneOf(RecordStatuses),
  isClosed: query.boolean(),
  isHeld: query.boolean(),
  dueBy: query.date(),
  ...pagingShape,
});

type RecordRequest = z.output<typeof recordRequest>;

export interface RecordDto extends Omit<RecordState, "version"> {
  departmentCode: string;
  recordTypeCode: string;
  holds: { id: number; number: string; reason: string; appliedOn: string }[];
}

const csvColumns: CsvColumns<RecordDto> = {
  Number: (record) => record.number,
  Title: (record) => record.title,
  Department: (record) => record.departmentCode,
  Type: (record) => record.recordTypeCode,
  Location: (record) => record.location,
  Created: (record) => record.createdOn,
  Closed: (record) => record.closedOn,
  "Disposal date": (record) => record.disposalDate,
  Status: (record) => record.status,
  Holds: (record) => record.holds.map((hold) => hold.number).join(" "),
};

const MaxExported = 10_000;

export class RecordService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  list(input: unknown): Paged<RecordDto> {
    const filter = parse(recordQuery, input);
    return this.#uow.read((tx) => mapPage(tx.records.list(filter), recordDto(tx)));
  }

  /** The records of a list as CSV, without pages. */
  export(input: unknown): string {
    const filter = parse(recordQuery, input);
    return this.#uow.read((tx) => {
      const { items } = tx.records.list({ ...filter, page: 1, pageSize: MaxExported });
      return toCsv(csvColumns, items.map(recordDto(tx)));
    });
  }

  get(id: number): RecordDto {
    return this.#uow.read((tx) => recordDto(tx)(recordWith(tx, id)));
  }

  history(id: number): HistoryEntry[] {
    return this.#uow.read((tx) => {
      const record = recordWith(tx, id);
      return recordHistory(record, tx.holds.of(record));
    });
  }

  register(actor: string, input: unknown): Promise<RecordDto> {
    const request = parse(recordRequest, input);
    return this.#uow.write(actor, (tx) => {
      const record = registerRecord(tx, request);
      tx.save();
      return recordDto(tx)(record);
    });
  }

  /** Registers several records, or none of them when one can't be. */
  registerBatch(actor: string, input: unknown): Promise<RecordDto[]> {
    const { records } = parse(batchRequest, input);
    return this.#uow.write(actor, (tx) => {
      const registered = records.map((request) => {
        const record = registerRecord(tx, request);
        tx.save();
        return record;
      });
      return registered.map(recordDto(tx));
    });
  }

  update(actor: string, id: number, input: unknown): Promise<RecordDto> {
    const request = parse(recordRequest, input);
    return this.#change(actor, id, (record, tx) => {
      const { department, type } = choices(tx, request, record);
      const holds = tx.holds.applied();
      if (type.id !== record.state.recordTypeId && holdsOn(record, holds).length > 0) {
        throw new BusinessRuleError("record_on_hold", `Record ${record.number} is under hold, so its type can't change.`);
      }
      record.update(request, department, type, tx.now);
      if (holdsOn(record, holds).length > 0) {
        record.retain();
      }
    });
  }

  close(actor: string, id: number, input: unknown): Promise<RecordDto> {
    const { event, closedOn } = parse(closeRequest, input);
    return this.#change(actor, id, (record, tx) => record.close(event, closedOn ?? dateOf(tx.now), typeOf(tx, record), tx.now));
  }

  reopen(actor: string, id: number): Promise<RecordDto> {
    return this.#change(actor, id, (record, tx) => record.reopen(typeOf(tx, record), tx.now));
  }

  /** The daily check: marks the records whose retention period is over, except those under hold. */
  markEligible(actor: string): Promise<{ id: number; number: string; title: string }[]> {
    return this.#uow.write(actor, (tx) => {
      const records = tx.records.toMarkEligible(dateOf(tx.now));
      records.forEach((record) => record.markEligible(tx.now));
      return records.map(({ id, state: { number, title } }) => ({ id, number, title }));
    });
  }

  #change(actor: string, id: number, change: (record: RetainedRecord, tx: Tx) => void): Promise<RecordDto> {
    return this.#uow.write(actor, (tx) => {
      const record = recordWith(tx, id);
      change(record, tx);
      return recordDto(tx)(record);
    });
  }
}

/** The department and type of a request. An inactive one can only stay as it is. */
function choices(tx: Tx, request: RecordRequest, record?: RetainedRecord): { department: Department; type: RecordType } {
  const department = found(tx.departments.get(request.departmentId), "Department", request.departmentId);
  const type = found(tx.recordTypes.get(request.recordTypeId), "Record type", request.recordTypeId);
  if (department.id !== record?.state.departmentId) {
    department.ensureActive();
  }
  if (type.id !== record?.state.recordTypeId) {
    type.ensureActive();
  }
  return { department, type };
}

function registerRecord(tx: Tx, request: RecordRequest): RetainedRecord {
  const { department, type } = choices(tx, request);
  return tx.records.add(RetainedRecord.register(tx.records.count() + 1, request, department, type, tx.actor, tx.now));
}

function typeOf(tx: Tx, { state: { recordTypeId } }: RetainedRecord): RecordType {
  return found(tx.recordTypes.get(recordTypeId), "Record type", recordTypeId);
}

export function recordWith(tx: Tx, id: number): RetainedRecord {
  return found(tx.records.get(id), "Record", id);
}

export function recordDto(tx: Tx): (record: RetainedRecord) => RecordDto {
  const applied: LegalHold[] = tx.holds.applied();
  return (record) => {
    const { version: _version, ...state } = record.state;
    return {
      ...state,
      id: record.id,
      departmentCode: tx.departments.get(state.departmentId)?.code ?? "",
      recordTypeCode: tx.recordTypes.get(state.recordTypeId)?.code ?? "",
      holds: holdsOn(record, applied).map(({ id, state: { number, reason, appliedOn } }) => ({ id, number, reason, appliedOn })),
    };
  };
}
