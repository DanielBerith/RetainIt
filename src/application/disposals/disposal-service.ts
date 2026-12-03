import { z } from "zod";
import { BusinessRuleError } from "../../domain/common/errors.js";
import { certificateLine, Disposal, DisposalStatuses, ensureDisposable, type DisposalState } from "../../domain/disposals/disposal.js";
import { toCsv, type CsvColumns } from "../common/csv.js";
import { mapPage, type Paged } from "../common/paging.js";
import { checkDateRange, idList, object, optionalText, pagingShape, parse, query, text } from "../common/validation.js";
import { recordWith } from "../records/record-service.js";
import { found, type AppUnitOfWork, type Certificate, type Tx } from "../repositories.js";

const requestRequest = object({
  recordIds: idList(Disposal.MaxRecords).refine((ids) => !Array.isArray(ids) || ids.length > 0, "Give at least one record."),
  comment: optionalText(Disposal.CommentMaxLength),
});

const rejectRequest = object({ reason: text(Disposal.CommentMaxLength) });

const completeRequest = object({ method: text(Disposal.MethodMaxLength) });

const disposalQuery = z
  .object({
    status: query.oneOf(DisposalStatuses),
    recordId: query.id(),
    from: query.date(),
    to: query.date(),
    ...pagingShape,
  })
  .superRefine((value, ctx) => checkDateRange(value.from, value.to, ctx, "to", "from"));

const certificateQuery = z
  .object({
    search: query.text(),
    department: query.text(),
    recordType: query.text(),
    from: query.date(),
    to: query.date(),
    ...pagingShape,
  })
  .superRefine((value, ctx) => checkDateRange(value.from, value.to, ctx, "to", "from"));

export interface DisposalDto extends Omit<DisposalState, "version"> {
  records: number;
}

export interface DisposalDetailsDto extends DisposalDto {
  items: {
    recordId: number;
    number: string;
    title: string;
    status: string;
    certificateNumber: string | null;
  }[];
}

const csvColumns: CsvColumns<Certificate> = {
  Certificate: (entry) => entry.number,
  Record: (entry) => entry.recordNumber,
  Title: (entry) => entry.title,
  Type: (entry) => entry.recordType,
  Department: (entry) => entry.department,
  Created: (entry) => entry.createdOn,
  "Disposal date": (entry) => entry.disposalDate,
  "Disposed on": (entry) => entry.disposedOn,
  Method: (entry) => entry.method,
  "Approved by": (entry) => entry.approvedBy,
  "Disposed by": (entry) => entry.disposedBy,
};

const MaxExported = 10_000;

export class DisposalService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  list(input: unknown): Paged<DisposalDto> {
    const filter = parse(disposalQuery, input);
    return this.#uow.read((tx) => mapPage(tx.disposals.list(filter), disposalDto));
  }

  get(id: number): DisposalDetailsDto {
    return this.#uow.read((tx) => detailsDto(tx, found(tx.disposals.get(id), "Disposal", id)));
  }

  /** Every record that was destroyed, the last ones first. */
  certificates(input: unknown): Paged<Certificate> {
    const filter = parse(certificateQuery, input);
    return this.#uow.read((tx) => tx.disposals.certificates(filter));
  }

  exportCertificates(input: unknown): string {
    const filter = parse(certificateQuery, input);
    return this.#uow.read((tx) => toCsv(csvColumns, tx.disposals.certificates({ ...filter, page: 1, pageSize: MaxExported }).items));
  }

  request(actor: string, input: unknown): Promise<DisposalDetailsDto> {
    const { recordIds, comment } = parse(requestRequest, input);
    return this.#uow.write(actor, (tx) => {
      const holds = tx.holds.applied();
      const records = recordIds.map((id) => recordWith(tx, id));
      for (const record of records) {
        ensureDisposable(record, holds);
        const open = tx.disposals.openWith(record.id);
        if (open) {
          throw new BusinessRuleError("already_requested", `Record ${record.number} is already part of disposal ${open.state.number}.`);
        }
      }
      const disposal = tx.disposals.add(Disposal.request(tx.disposals.count() + 1, records, comment, tx.actor, tx.now));
      tx.save();
      return detailsDto(tx, disposal);
    });
  }

  approve(actor: string, id: number): Promise<DisposalDetailsDto> {
    return this.#change(actor, id, (disposal, tx) => {
      disposal.approve(tx.actor, tx.now);
      const holds = tx.holds.applied();
      disposal.items.forEach((item) => ensureDisposable(recordWith(tx, item.recordId), holds));
    });
  }

  reject(actor: string, id: number, input: unknown): Promise<DisposalDetailsDto> {
    const { reason } = parse(rejectRequest, input);
    return this.#change(actor, id, (disposal, tx) => disposal.reject(reason, tx.actor, tx.now));
  }

  removeRecord(actor: string, id: number, recordId: number): Promise<DisposalDetailsDto> {
    return this.#change(actor, id, (disposal) => disposal.remove(recordId));
  }

  /** Records that the records were destroyed, and writes the certificate. */
  complete(actor: string, id: number, input: unknown): Promise<DisposalDetailsDto> {
    const { method } = parse(completeRequest, input);
    return this.#change(actor, id, (disposal, tx) => {
      const holds = tx.holds.applied();
      const records = disposal.items.map((item) => recordWith(tx, item.recordId));
      const lines = records.map((record) => {
        const { recordTypeId, departmentId } = record.state;
        const type = found(tx.recordTypes.get(recordTypeId), "Record type", recordTypeId);
        return certificateLine(record, type, found(tx.departments.get(departmentId), "Department", departmentId));
      });
      const certificate = disposal.complete(method, lines, tx.actor, tx.now);
      records.forEach((record, i) => {
        ensureDisposable(record, holds);
        record.dispose(certificate[i]?.state.number ?? disposal.state.number, tx.now);
      });
    });
  }

  #change(actor: string, id: number, change: (disposal: Disposal, tx: Tx) => void): Promise<DisposalDetailsDto> {
    return this.#uow.write(actor, (tx) => {
      const disposal = found(tx.disposals.get(id), "Disposal", id);
      change(disposal, tx);
      return detailsDto(tx, disposal);
    });
  }
}

function disposalDto(disposal: Disposal): DisposalDto {
  const { version: _version, ...state } = disposal.state;
  return { ...state, id: disposal.id, records: disposal.items.length };
}

function detailsDto(tx: Tx, disposal: Disposal): DisposalDetailsDto {
  const items = disposal.items.map(({ recordId }) => {
    const { number, title, status, certificateNumber } = recordWith(tx, recordId).state;
    return { recordId, number, title, status, certificateNumber };
  });
  return { ...disposalDto(disposal), items };
}
