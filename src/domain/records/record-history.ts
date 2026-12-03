import { maxDate, type DateOnly } from "../common/dates.js";
import type { LegalHold } from "../holds/legal-hold.js";
import type { RetainedRecord } from "./record.js";

export interface HistoryEntry {
  on: DateOnly;
  what: string;
  text: string | null;
}

/** What happened to a record, in order. Holds are those that were ever on the record or its type. */
export function recordHistory({ state: r }: RetainedRecord, holds: readonly LegalHold[]): HistoryEntry[] {
  const entries: (Omit<HistoryEntry, "on"> & { on: DateOnly | null })[] = [
    { on: r.createdOn, what: "Created", text: null },
    { on: r.registeredOn, what: "Registered", text: r.location },
    { on: r.closedOn, what: "Closed", text: r.closingEvent },
    ...holds
      .filter(
        ({ state: h }) => (h.releasedOn ?? r.registeredOn) >= r.registeredOn && (r.disposedOn === null || h.appliedOn <= r.disposedOn),
      )
      .flatMap(({ state: h }) => [
        { on: maxDate(h.appliedOn, r.registeredOn), what: `Hold ${h.number} applied`, text: h.reason },
        { on: h.releasedOn, what: `Hold ${h.number} released`, text: h.releaseReason },
      ]),
    { on: r.eligibleOn, what: "Eligible for disposal", text: null },
    { on: r.disposedOn, what: "Disposed", text: r.certificateNumber },
  ];
  return entries.filter((entry): entry is HistoryEntry => entry.on !== null).toSorted((a, b) => a.on.localeCompare(b.on));
}
