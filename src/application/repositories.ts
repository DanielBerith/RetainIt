import type { CatalogItem, CatalogState, Department } from "../domain/catalog/catalog-item.js";
import type { RecordType } from "../domain/catalog/record-type.js";
import type { DateOnly } from "../domain/common/dates.js";
import { NotFoundError } from "../domain/common/errors.js";
import type { CertificateLine, Disposal, DisposalStatus } from "../domain/disposals/disposal.js";
import type { HoldStatus, LegalHold } from "../domain/holds/legal-hold.js";
import type { RecordStatus, RetainedRecord } from "../domain/records/record.js";
import type { RecordGroup } from "../domain/records/retention-figures.js";
import type { AuditRepositories } from "./audit/audit-service.js";
import type { PageRequest, Paged } from "./common/paging.js";
import type { Transaction, UnitOfWork } from "./common/ports.js";

export interface CatalogFilter extends PageRequest {
  search?: string | undefined;
  isActive?: boolean | undefined;
}

export interface CatalogRepository<I extends CatalogItem<CatalogState>> {
  get(id: number): I | undefined;
  all(): I[];
  codeTaken(code: string): boolean;
  list(filter: CatalogFilter): Paged<I>;
  add(item: I): I;
}

export interface RecordFilter extends PageRequest {
  search?: string | undefined;
  departmentId?: number | undefined;
  recordTypeId?: number | undefined;
  status?: RecordStatus | undefined;
  isClosed?: boolean | undefined;
  isHeld?: boolean | undefined;
  /** Only records that are kept and can go by this date. */
  dueBy?: DateOnly | undefined;
}

export interface RecordRepository {
  get(id: number): RetainedRecord | undefined;
  count(): number;
  /** Records of a type that weren't disposed of. */
  keptOfType(recordTypeId: number): RetainedRecord[];
  countKept(recordTypeId: number): number;
  /** Active records whose retention period is over, without those under hold. */
  toMarkEligible(today: DateOnly): RetainedRecord[];
  list(filter: RecordFilter): Paged<RetainedRecord>;
  groups(): RecordGroup[];
  /** Disposal dates of the records that are kept and not under hold. */
  disposalDates(): { disposalDate: DateOnly | null; records: number }[];
  add(record: RetainedRecord): RetainedRecord;
}

export interface HoldFilter extends PageRequest {
  search?: string | undefined;
  status?: HoldStatus | undefined;
  recordId?: number | undefined;
  recordTypeId?: number | undefined;
}

export interface HoldRepository {
  get(id: number): LegalHold | undefined;
  count(): number;
  applied(): LegalHold[];
  /** Holds that were ever on a record or its type. */
  of(record: RetainedRecord): LegalHold[];
  list(filter: HoldFilter): Paged<LegalHold>;
  add(hold: LegalHold): LegalHold;
}

export interface DisposalFilter extends PageRequest {
  status?: DisposalStatus | undefined;
  recordId?: number | undefined;
  from?: DateOnly | undefined;
  to?: DateOnly | undefined;
}

export interface CertificateFilter extends PageRequest {
  search?: string | undefined;
  department?: string | undefined;
  recordType?: string | undefined;
  from?: DateOnly | undefined;
  to?: DateOnly | undefined;
}

export interface Certificate extends CertificateLine {
  disposedOn: DateOnly | null;
  approvedBy: string | null;
  disposedBy: string | null;
  method: string | null;
}

export interface DisposalRepository {
  get(id: number): Disposal | undefined;
  count(): number;
  /** The unfinished disposal a record is part of. */
  openWith(recordId: number): Disposal | undefined;
  list(filter: DisposalFilter): Paged<Disposal>;
  certificates(filter: CertificateFilter): Paged<Certificate>;
  add(disposal: Disposal): Disposal;
}

export interface Repositories extends AuditRepositories {
  departments: CatalogRepository<Department>;
  recordTypes: CatalogRepository<RecordType>;
  records: RecordRepository;
  holds: HoldRepository;
  disposals: DisposalRepository;
}

export type AppUnitOfWork = UnitOfWork<Repositories>;
export type Tx = Transaction<Repositories>;

export function found<T>(value: T | undefined, entityName: string, key: number | string): T {
  if (value === undefined) {
    throw new NotFoundError(entityName, key);
  }
  return value;
}
