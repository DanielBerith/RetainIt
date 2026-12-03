import { addMonths, type DateOnly } from "../common/dates.js";
import { Guard } from "../common/guard.js";
import { CatalogItem, newItem, type CatalogState } from "./catalog-item.js";

/** What a retention period counts from. */
export const RetentionTriggers = ["Created", "Closed"] as const;
export type RetentionTrigger = (typeof RetentionTriggers)[number];

export interface RetentionRule {
  retentionMonths: number;
  trigger: RetentionTrigger;
}

export interface RecordTypeState extends CatalogState, RetentionRule {}

export class RecordType extends CatalogItem<RecordTypeState> {
  static readonly MaxMonths = 1_200;

  readonly kind = "Record type";

  static create(code: string, name: string, rule: RetentionRule): RecordType {
    const type = new RecordType({ ...newItem(code, name), retentionMonths: 1, trigger: "Created" });
    type.setRule(rule);
    return type;
  }

  setRule({ retentionMonths, trigger }: RetentionRule): void {
    this.change({ retentionMonths: Guard.range(retentionMonths, "Retention", 1, RecordType.MaxMonths), trigger });
  }
}

/** The first day on which a record may go, or null as long as its retention period hasn't started. */
export function disposalDate({ retentionMonths, trigger }: RetentionRule, createdOn: DateOnly, closedOn: DateOnly | null): DateOnly | null {
  const start = trigger === "Created" ? createdOn : closedOn;
  return start === null ? null : addMonths(start, retentionMonths);
}
