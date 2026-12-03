import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, ok, problem } from "../support/client.js";
import { Contract, Invoice, Legal, startApp, type TestApp } from "../support/harness.js";

describe("departments and record types", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  const minutes = { code: "minutes", name: "Minutes", retentionMonths: 24, trigger: "created" };

  it("add a record type with its retention", async () => {
    const response = await t.client.post("/api/record-types", { ...minutes, trigger: "Created" });
    expect(created(response)).toEqual({
      id: 3,
      code: "MINUTES",
      name: "Minutes",
      isActive: true,
      retentionMonths: 24,
      trigger: "Created",
    });
    expect(response.location).toBe("/api/record-types/3");
  });

  it("check the details of a record type", async () => {
    const taken = { ...minutes, code: "INVOICE", trigger: "Closed" };
    expect(problem(await t.client.post("/api/record-types", taken), 409).detail).toBe("Record type code INVOICE is already in use.");
    const body = problem(await t.client.post("/api/record-types", { ...minutes, code: "A B", retentionMonths: 0, trigger: "Never" }), 400);
    expect(Object.keys(body.errors).sort()).toEqual(["code", "retentionMonths", "trigger"]);
  });

  it("give existing records another disposal date", async () => {
    const [due] = await t.api.eligible();
    const later = await t.api.record({ createdOn: "2025-06-01" });
    const gone = await t.api.record();
    await t.api.check();
    await t.api.disposed(gone);
    const update = (retentionMonths: number) =>
      t.client.put(`/api/record-types/${Invoice}`, { name: "Invoices", retentionMonths, trigger: "Created" });
    ok(await update(36));
    expect(await t.api.get(due ?? 0)).toMatchObject({ status: "Active", disposalDate: "2027-01-10" });
    expect(await t.api.get(later)).toMatchObject({ disposalDate: "2028-06-01" });
    expect(await t.api.get(gone)).toMatchObject({ status: "Disposed", disposalDate: "2026-01-10" });
    ok(await update(6));
    expect(await t.api.check()).toEqual(["REC-000001", "REC-000002"]);
  });

  it("manage departments", async () => {
    expect(created(await t.client.post("/api/departments", { code: "staff", name: "Staff" }))).toMatchObject({ id: 3, code: "STAFF" });
    expect(ok(await t.client.put("/api/departments/3", { name: "Human resources" })).name).toBe("Human resources");
    const names = async (query: string) => (await t.client.getOk(`/api/departments?${query}`)).items.map((item: any) => item.code);
    ok(await t.client.post("/api/departments/3/deactivate"));
    expect(problem(await t.client.post("/api/departments/3/deactivate"), 422).code).toBe("department_already_inactive");
    expect(await names("")).toEqual(["FINANCE", "LEGAL", "STAFF"]);
    expect(await names("isActive=true&search=fin")).toEqual(["FINANCE"]);
    expect(await names("page=2&pageSize=2")).toEqual(["STAFF"]);
  });

  it("can't be chosen while inactive, but stay on what they are on", async () => {
    const id = await t.api.record({ departmentId: Legal, recordTypeId: Contract });
    ok(await t.client.post(`/api/departments/${Legal}/deactivate`));
    ok(await t.client.post(`/api/record-types/${Contract}/deactivate`));
    expect(problem(await t.api.postRecord({ departmentId: Legal }), 422).code).toBe("department_inactive");
    expect(problem(await t.api.postRecord({ recordTypeId: Contract }), 422).code).toBe("record_type_inactive");
    const change = { title: "Contract 2", departmentId: Legal, recordTypeId: Contract, createdOn: "2024-01-10" };
    expect(ok(await t.client.put(`/api/records/${id}`, change)).title).toBe("Contract 2");
  });
});
