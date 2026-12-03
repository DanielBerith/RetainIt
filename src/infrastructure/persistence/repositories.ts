import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, not, or, sql, type SQL } from "drizzle-orm";
import { paged, pageWindow, type Paged } from "../../application/common/paging.js";
import type {
  Certificate,
  CertificateFilter,
  DisposalFilter,
  DisposalRepository,
  HoldFilter,
  HoldRepository,
  RecordFilter,
  RecordRepository,
  Repositories,
} from "../../application/repositories.js";
import { Department } from "../../domain/catalog/catalog-item.js";
import { RecordType } from "../../domain/catalog/record-type.js";
import type { DateOnly } from "../../domain/common/dates.js";
import type { Disposal } from "../../domain/disposals/disposal.js";
import type { LegalHold } from "../../domain/holds/legal-hold.js";
import type { RecordStatus, RetainedRecord } from "../../domain/records/record.js";
import type { RecordGroup } from "../../domain/records/retention-figures.js";
import { SqliteAuditRepository } from "./audit-repository.js";
import { SqliteCatalogRepository } from "./catalog-repository.js";
import {
  departmentMapping,
  disposalMapping,
  holdMapping,
  recordMapping,
  recordTypeMapping,
  restoreDisposal,
  restoreHold,
  restoreRecord,
} from "./mappings.js";
import { allOf, contains, countRows, equalsIgnoringCase, groupBy, Repository } from "./repository.js";
import { certificateEntries, departments, disposalItems, disposals, legalHolds, records, recordTypes } from "./schema.js";
import type { RepositoryContext } from "./unit-of-work.js";

const isKept = ne(records.status, "Disposed");

const isHeld = sql<boolean>`exists (
  select 1 from ${legalHolds}
  where ${legalHolds.status} = 'Applied' and (${legalHolds.recordId} = ${records.id} or ${legalHolds.recordTypeId} = ${records.recordTypeId})
)`;

const isKeptUnderHold = and(isKept, isHeld) ?? isHeld;

export class SqliteRecordRepository extends Repository<RetainedRecord> implements RecordRepository {
  protected readonly mapping = recordMapping;

  get(id: number): RetainedRecord | undefined {
    return this.#find(eq(records.id, id))[0];
  }

  count(): number {
    return countRows(this.db, records, undefined);
  }

  keptOfType(recordTypeId: number): RetainedRecord[] {
    return this.#find(and(eq(records.recordTypeId, recordTypeId), isKept));
  }

  countKept(recordTypeId: number): number {
    return countRows(this.db, records, and(eq(records.recordTypeId, recordTypeId), isKept));
  }

  toMarkEligible(today: DateOnly): RetainedRecord[] {
    return this.#find(and(eq(records.status, "Active"), lte(records.disposalDate, today), not(isHeld)));
  }

  list(filter: RecordFilter): Paged<RetainedRecord> {
    const r = records;
    const condition = allOf([
      filter.search
        ? or(contains(r.number, filter.search), contains(r.title, filter.search), contains(r.location, filter.search))
        : undefined,
      filter.departmentId === undefined ? undefined : eq(r.departmentId, filter.departmentId),
      filter.recordTypeId === undefined ? undefined : eq(r.recordTypeId, filter.recordTypeId),
      filter.status === undefined ? undefined : eq(r.status, filter.status),
      filter.isClosed === undefined ? undefined : filter.isClosed ? isNotNull(r.closedOn) : isNull(r.closedOn),
      filter.isHeld === undefined ? undefined : filter.isHeld ? isKeptUnderHold : not(isKeptUnderHold),
      filter.dueBy === undefined ? undefined : and(isKept, lte(r.disposalDate, filter.dueBy)),
    ]);
    const order = filter.dueBy === undefined ? [asc(r.id)] : [asc(r.disposalDate), asc(r.id)];
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db
      .select()
      .from(r)
      .where(condition)
      .orderBy(...order)
      .limit(size)
      .offset(offset)
      .all();
    return paged(this.#restore(rows), page, size, countRows(this.db, r, condition));
  }

  groups(): RecordGroup[] {
    const { departmentId, recordTypeId, status } = records;
    const held = sql<number>`${isKeptUnderHold}`;
    return this.db
      .select({ departmentId, recordTypeId, status, isHeld: held, records: count() })
      .from(records)
      .groupBy(departmentId, recordTypeId, status, held)
      .all()
      .map((row) => ({ ...row, status: row.status as RecordStatus, isHeld: row.isHeld === 1 }));
  }

  disposalDates(): { disposalDate: DateOnly | null; records: number }[] {
    const { disposalDate } = records;
    return this.db
      .select({ disposalDate, records: count() })
      .from(records)
      .where(and(isKept, not(isHeld)))
      .groupBy(disposalDate)
      .all();
  }

  #find(condition: SQL | undefined): RetainedRecord[] {
    return this.#restore(this.db.select().from(records).where(condition).orderBy(asc(records.id)).all());
  }

  #restore(rows: readonly (typeof records.$inferSelect)[]): RetainedRecord[] {
    return rows.map((row) => this.loaded(row.id, () => restoreRecord(row)));
  }
}

export class SqliteHoldRepository extends Repository<LegalHold> implements HoldRepository {
  protected readonly mapping = holdMapping;

  get(id: number): LegalHold | undefined {
    return this.#find(eq(legalHolds.id, id))[0];
  }

  count(): number {
    return countRows(this.db, legalHolds, undefined);
  }

  applied(): LegalHold[] {
    return this.#find(eq(legalHolds.status, "Applied"));
  }

  of(record: RetainedRecord): LegalHold[] {
    return this.#find(or(eq(legalHolds.recordId, record.id), eq(legalHolds.recordTypeId, record.state.recordTypeId)));
  }

  list(filter: HoldFilter): Paged<LegalHold> {
    const h = legalHolds;
    const condition = allOf([
      filter.search ? or(contains(h.number, filter.search), contains(h.reason, filter.search)) : undefined,
      filter.status === undefined ? undefined : eq(h.status, filter.status),
      filter.recordId === undefined ? undefined : eq(h.recordId, filter.recordId),
      filter.recordTypeId === undefined ? undefined : eq(h.recordTypeId, filter.recordTypeId),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(h).where(condition).orderBy(desc(h.id)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, h, condition));
  }

  #find(condition: SQL | undefined): LegalHold[] {
    return this.#restore(this.db.select().from(legalHolds).where(condition).orderBy(asc(legalHolds.id)).all());
  }

  #restore(rows: readonly (typeof legalHolds.$inferSelect)[]): LegalHold[] {
    return rows.map((row) => this.loaded(row.id, () => restoreHold(row)));
  }
}

export class SqliteDisposalRepository extends Repository<Disposal> implements DisposalRepository {
  protected readonly mapping = disposalMapping;

  get(id: number): Disposal | undefined {
    return this.#restore(this.db.select().from(disposals).where(eq(disposals.id, id)).all())[0];
  }

  count(): number {
    return countRows(this.db, disposals, undefined);
  }

  openWith(recordId: number): Disposal | undefined {
    const isOpen = inArray(disposals.status, ["Requested", "Approved"]);
    return this.#restore(
      this.db
        .select()
        .from(disposals)
        .where(and(isOpen, this.#has(recordId)))
        .all(),
    )[0];
  }

  list(filter: DisposalFilter): Paged<Disposal> {
    const d = disposals;
    const condition = allOf([
      filter.status === undefined ? undefined : eq(d.status, filter.status),
      filter.recordId === undefined ? undefined : this.#has(filter.recordId),
      filter.from === undefined ? undefined : gte(d.requestedOn, filter.from),
      filter.to === undefined ? undefined : lte(d.requestedOn, filter.to),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(d).where(condition).orderBy(desc(d.id)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, d, condition));
  }

  certificates(filter: CertificateFilter): Paged<Certificate> {
    const [c, d] = [certificateEntries, disposals];
    const inPeriod = allOf([
      filter.from === undefined ? undefined : gte(d.completedOn, filter.from),
      filter.to === undefined ? undefined : lte(d.completedOn, filter.to),
    ]);
    const condition = allOf([
      filter.search
        ? or(contains(c.number, filter.search), contains(c.recordNumber, filter.search), contains(c.title, filter.search))
        : undefined,
      filter.department ? equalsIgnoringCase(c.department, filter.department) : undefined,
      filter.recordType ? equalsIgnoringCase(c.recordType, filter.recordType) : undefined,
      inPeriod ? inArray(c.disposalId, this.db.select({ id: d.id }).from(d).where(inPeriod)) : undefined,
    ]);
    const { page, size, offset } = pageWindow(filter);
    const items = this.db
      .select({
        number: c.number,
        recordId: c.recordId,
        recordNumber: c.recordNumber,
        title: c.title,
        recordType: c.recordType,
        department: c.department,
        createdOn: c.createdOn,
        disposalDate: c.disposalDate,
        disposedOn: d.completedOn,
        approvedBy: d.decidedBy,
        disposedBy: d.completedBy,
        method: d.method,
      })
      .from(c)
      .innerJoin(d, eq(d.id, c.disposalId))
      .where(condition)
      .orderBy(desc(d.completedOn), asc(c.id))
      .limit(size)
      .offset(offset)
      .all();
    return paged(items, page, size, countRows(this.db, c, condition));
  }

  #has(recordId: number): SQL {
    const i = disposalItems;
    return inArray(disposals.id, this.db.select({ id: i.disposalId }).from(i).where(eq(i.recordId, recordId)));
  }

  #restore(rows: readonly (typeof disposals.$inferSelect)[]): Disposal[] {
    const [i, c] = [disposalItems, certificateEntries];
    const ids = rows.map((row) => row.id);
    const items = groupBy(this.db.select().from(i).where(inArray(i.disposalId, ids)).orderBy(asc(i.id)).all(), (row) => row.disposalId);
    const entries = groupBy(this.db.select().from(c).where(inArray(c.disposalId, ids)).orderBy(asc(c.id)).all(), (row) => row.disposalId);
    return rows.map((row) => this.loaded(row.id, () => restoreDisposal(row, items.get(row.id) ?? [], entries.get(row.id) ?? [])));
  }
}

export function createRepositories(context: RepositoryContext): Repositories {
  return {
    departments: new SqliteCatalogRepository(context, departmentMapping, departments, Department),
    recordTypes: new SqliteCatalogRepository(context, recordTypeMapping, recordTypes, RecordType),
    records: new SqliteRecordRepository(context),
    holds: new SqliteHoldRepository(context),
    disposals: new SqliteDisposalRepository(context),
    audit: new SqliteAuditRepository(context.db),
  };
}
