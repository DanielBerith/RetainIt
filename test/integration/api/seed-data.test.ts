import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DisposalStatuses } from "../../../src/domain/disposals/disposal.js";
import { HoldStatuses } from "../../../src/domain/holds/legal-hold.js";
import { RecordStatuses } from "../../../src/domain/records/record.js";
import { seedSampleData } from "../../../src/infrastructure/seeding/sample-data.js";
import { startApp, type TestApp } from "../support/harness.js";

describe("the sample data", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp({ seed: true });
  });

  afterAll(async () => {
    await t.close();
  });

  const items = async (url: string): Promise<any[]> => (await t.client.getOk(url)).items;
  const statuses = async (url: string) => [...new Set((await items(url)).map((item) => item.status))].sort();

  it("has records, holds and disposals in every status", async () => {
    expect(await statuses("/api/records")).toEqual([...RecordStatuses].sort());
    expect(await statuses("/api/holds")).toEqual([...HoldStatuses].sort());
    expect(await statuses("/api/disposals")).toEqual([...DisposalStatuses].sort());
  });

  it("has holds on a record and on a type", async () => {
    const holds = await items("/api/holds?status=Applied");
    expect(holds.map((hold) => [hold.target, hold.records])).toEqual([
      ["REC-000009", 1],
      ["CONTRACT", 3],
    ]);
    expect(await items("/api/reports/under-hold")).toHaveLength(4);
  });

  it("has records of which the retention hasn't started, runs and is over", async () => {
    const { overdue, months } = await t.client.getOk("/api/reports/forecast");
    expect([overdue, months.some((month: any) => month.records > 0)]).toEqual([4, true]);
    expect((await items("/api/records")).filter((record) => record.disposalDate === null)).toHaveLength(1);
  });

  it("is added only once", async () => {
    expect(await seedSampleData(t.app.servicesAt, t.clock)).toBe(false);
  });

  it.each(["2026-01-01T00:00:00Z", "2028-02-29T23:59:00Z", "2027-12-31T06:00:00Z"])("loads on %s", async (now) => {
    const other = await startApp({ seed: true, now });
    expect((await other.client.getOk("/api/records?status=Disposed")).totalCount).toBe(2);
    expect((await other.client.getOk("/api/records?status=Eligible")).totalCount).toBe(4);
    await other.close();
  });
});
