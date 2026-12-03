import type { CatalogItem, CatalogState, Department } from "../../domain/catalog/catalog-item.js";
import type { RecordType } from "../../domain/catalog/record-type.js";
import { CertificateEntry, Disposal, DisposalItem, type DisposalStatus } from "../../domain/disposals/disposal.js";
import { LegalHold, type HoldStatus } from "../../domain/holds/legal-hold.js";
import { RetainedRecord, type RecordStatus } from "../../domain/records/record.js";
import type { AggregateMapping, ChildMapping, VersionedTable } from "./change-tracker.js";
import { certificateEntries, departments, disposalItems, disposals, legalHolds, records, recordTypes } from "./schema.js";

type Stored = CatalogItem<CatalogState> | RetainedRecord | LegalHold | Disposal;

function mapping<A extends Stored>(
  entityType: string,
  table: VersionedTable,
  children: readonly ChildMapping<A>[] = [],
): AggregateMapping<A> {
  return {
    entityType,
    table,
    row: ({ state }) => {
      const { id: _id, version: _version, ...row } = state;
      return row;
    },
    children,
  };
}

export const departmentMapping = mapping<Department>("Department", departments);
export const recordTypeMapping = mapping<RecordType>("RecordType", recordTypes);
export const recordMapping = mapping<RetainedRecord>("Record", records);
export const holdMapping = mapping<LegalHold>("LegalHold", legalHolds);

export const disposalMapping = mapping<Disposal>("Disposal", disposals, [
  {
    entityType: "DisposalItem",
    table: disposalItems,
    rows: (disposal) => disposal.items.map((item) => ({ entity: item, row: { disposalId: disposal.id, recordId: item.recordId } })),
  },
  {
    entityType: "CertificateEntry",
    table: certificateEntries,
    rows: (disposal) => disposal.certificate.map((entry) => ({ entity: entry, row: { disposalId: disposal.id, ...entry.state } })),
  },
]);

export function restoreRecord(row: typeof records.$inferSelect): RetainedRecord {
  return RetainedRecord.restore({ ...row, status: row.status as RecordStatus });
}

export function restoreHold(row: typeof legalHolds.$inferSelect): LegalHold {
  return LegalHold.restore({ ...row, status: row.status as HoldStatus });
}

export function restoreDisposal(
  row: typeof disposals.$inferSelect,
  items: readonly (typeof disposalItems.$inferSelect)[],
  entries: readonly (typeof certificateEntries.$inferSelect)[],
): Disposal {
  return Disposal.restore(
    { ...row, status: row.status as DisposalStatus },
    items.map((item) => new DisposalItem(item.id, item.recordId)),
    entries.map(({ id, disposalId: _disposal, ...entry }) => new CertificateEntry(id, entry)),
  );
}
