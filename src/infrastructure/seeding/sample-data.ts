import { SystemActor, type Clock } from "../../application/common/ports.js";
import type { Services } from "../../application/services.js";
import { addDays, addMonths, atTime, dateOf } from "../../domain/common/dates.js";
import { ManualClock } from "../time/clocks.js";

const clerk = "user1";
const manager = "user2";
const counsel = "user3";

const departments = { FINANCE: "Finance", LEGAL: "Legal", STAFF: "Human resources", OFFICE: "Office management" };

const recordTypes = [
  { code: "INVOICE", name: "Invoices", retentionMonths: 84, trigger: "Created" },
  { code: "CONTRACT", name: "Contracts", retentionMonths: 60, trigger: "Closed" },
  { code: "APPLICATION", name: "Job applications", retentionMonths: 6, trigger: "Closed" },
  { code: "MINUTES", name: "Minutes of meetings", retentionMonths: 24, trigger: "Created" },
];

/** Title, department, record type, and the months since it was created and closed. */
const sampleRecords: [string, string, string, number, number?][] = [
  ["Invoices, box 1", "FINANCE", "INVOICE", 100],
  ["Invoices, box 2", "FINANCE", "INVOICE", 98],
  ["Invoices, box 3", "FINANCE", "INVOICE", 82],
  ["Contract with Supplier A", "LEGAL", "CONTRACT", 120, 75],
  ["Contract with Supplier B", "LEGAL", "CONTRACT", 110, 74],
  ["Contract with Supplier C", "LEGAL", "CONTRACT", 40],
  ["Minutes, binder 1", "OFFICE", "MINUTES", 39],
  ["Minutes, binder 2", "OFFICE", "MINUTES", 33],
  ["Minutes, binder 3", "OFFICE", "MINUTES", 30],
  ["Minutes, binder 4", "OFFICE", "MINUTES", 15],
  ["Applications for job 101", "STAFF", "APPLICATION", 20, 18],
  ["Applications for job 102", "STAFF", "APPLICATION", 19, 15],
];

/** Replays a year of disposals and holds, so the sample records pass the same rules as real ones. */
export async function seedSampleData(servicesAt: (clock: Clock) => Services, clock: Clock): Promise<boolean> {
  if (servicesAt(clock).departments.list({}).totalCount > 0) {
    return false;
  }
  const today = dateOf(clock.now());
  const past = new ManualClock(atTime(addDays(today, -365), 8));
  const services = servicesAt(past);
  const { records, holds, disposals } = services;
  const ids = await addRecords(services, (months) => addMonths(today, -months));
  const goTo = async (daysAgo: number) => {
    past.set(atTime(addDays(today, -daysAgo), 8));
    await records.markEligible(SystemActor);
  };
  const request = async (...titles: string[]) => {
    const { id } = await disposals.request(clerk, { recordIds: titles.map((title) => ids.get(title)) });
    return id;
  };

  await goTo(360);
  const boxes = await request("Invoices, box 1", "Applications for job 101");
  await disposals.approve(manager, boxes);
  await goTo(350);
  await disposals.complete(clerk, boxes, { method: "Shredded" });

  await goTo(300);
  const audit = await holds.apply(counsel, { recordId: ids.get("Invoices, box 2"), reason: "Tax audit" });
  await goTo(200);
  await holds.release(counsel, audit.id, { reason: "The audit is finished" });
  await goTo(150);
  const early = await request("Minutes, binder 2");
  await disposals.reject(manager, early, { reason: "Still needed for a project" });

  await goTo(60);
  await holds.apply(counsel, {
    recordTypeId: services.recordTypes.list({ search: "CONTRACT" }).items[0]?.id,
    reason: "Dispute with Supplier A",
  });
  await holds.apply(counsel, { recordId: ids.get("Minutes, binder 3"), reason: "Mentions the dispute with Supplier A" });
  await goTo(20);
  await disposals.approve(manager, await request("Minutes, binder 1"));
  await goTo(3);
  await request("Applications for job 102");
  await goTo(0);
  return true;
}

async function addRecords({ departments: units, recordTypes: types, records }: Services, monthsAgo: (months: number) => string) {
  const codes = new Map<string, number>();
  for (const [code, name] of Object.entries(departments)) {
    codes.set(code, (await units.create(clerk, { code, name })).id);
  }
  for (const type of recordTypes) {
    codes.set(type.code, (await types.create(clerk, type)).id);
  }
  const ids = new Map<string, number>();
  for (const [title, department, type, created, closed] of sampleRecords) {
    const request = { title, departmentId: codes.get(department), recordTypeId: codes.get(type), createdOn: monthsAgo(created) };
    const { id } = await records.register(clerk, { ...request, location: `Archive, shelf ${ids.size + 1}` });
    if (closed !== undefined) {
      await records.close(clerk, id, { event: "Finished", closedOn: monthsAgo(closed) });
    }
    ids.set(title, id);
  }
  return ids;
}
