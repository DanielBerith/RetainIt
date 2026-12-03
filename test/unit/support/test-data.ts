import { expect } from "vitest";
import { Department, newItem } from "../../../src/domain/catalog/catalog-item.js";
import { RecordType, type RetentionRule } from "../../../src/domain/catalog/record-type.js";
import { BusinessRuleError } from "../../../src/domain/common/errors.js";
import { LegalHold, type HoldTarget } from "../../../src/domain/holds/legal-hold.js";
import { RetainedRecord, type RecordDetails } from "../../../src/domain/records/record.js";

/** Monday 16 March 2026, 09:00 UTC. */
export const Now = new Date("2026-03-16T09:00:00Z");
export const Today = "2026-03-16";

export function on(date: string): Date {
  return new Date(`${date}T09:00:00Z`);
}

export function department(id = 3): Department {
  const created = new Department(newItem("FINANCE", "Finance"));
  created.assignId(id);
  return created;
}

/** A type that keeps records for two years. */
export function recordType(rule: Partial<RetentionRule> = {}, id = 5): RecordType {
  const created = RecordType.create("INVOICE", "Invoices", { retentionMonths: 24, trigger: "Created", ...rule });
  created.assignId(id);
  return created;
}

export const ByCreation = recordType();
export const ByClosing = recordType({ trigger: "Closed" }, 6);

let lastId = 0;

export function record(type = ByCreation, details: Partial<RecordDetails> = {}): RetainedRecord {
  const id = ++lastId;
  const all = { title: "Invoices, box 1", location: null, createdOn: "2024-03-16", ...details };
  const registered = RetainedRecord.register(id, all, department(), type, "user1", Now);
  registered.assignId(id);
  return registered;
}

export function eligible(): RetainedRecord {
  const due = record();
  due.markEligible(Now);
  due.dequeueEvents();
  return due;
}

export function hold(target: Partial<HoldTarget>, appliedOn = Today): LegalHold {
  const id = ++lastId;
  const placed = LegalHold.place(id, { recordId: null, recordTypeId: null, ...target }, "Tax audit", "user3", on(appliedOn));
  placed.assignId(id);
  return placed;
}

/** Runs <act> and returns the code of the rule it broke. */
export function brokenRule(act: () => unknown): string {
  try {
    act();
  } catch (error) {
    expect(error).toBeInstanceOf(BusinessRuleError);
    return (error as BusinessRuleError).code;
  }
  throw new Error("No rule was broken.");
}
