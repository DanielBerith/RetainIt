import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, ok, problem } from "../support/client.js";
import { Contract, Finance, Invoice, Legal, NewRecord, startApp, Today, type TestApp } from "../support/harness.js";

describe("records", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  it("are registered with a disposal date", async () => {
    const response = await t.api.postRecord({ location: "Archive, shelf 1" });
    const record = created(response);
    expect(response.location).toBe(`/api/records/${record.id}`);
    expect(record).toMatchObject({
      number: "REC-000001",
      title: "Invoices, box 1",
      location: "Archive, shelf 1",
      departmentCode: "FINANCE",
      recordTypeCode: "INVOICE",
      disposalDate: "2026-01-10",
      status: "Active",
      registeredOn: Today,
      holds: [],
    });
    expect(await t.api.get(record.id)).toEqual(record);
  });

  it("need a department, a type and a date in the past", async () => {
    expect(problem(await t.api.postRecord({ departmentId: 99 }), 404).detail).toBe("Department 99 was not found.");
    expect(problem(await t.api.postRecord({ recordTypeId: 99 }), 404).detail).toBe("Record type 99 was not found.");
    expect(problem(await t.api.postRecord({ createdOn: "2026-03-17" }), 422).code).toBe("date_in_future");
    const body = problem(await t.client.post("/api/records", { title: "", createdOn: "soon" }), 400);
    expect(Object.keys(body.errors).sort()).toEqual(["createdOn", "departmentId", "recordTypeId", "title"]);
  });

  it("are registered together or not at all", async () => {
    const batch = (...records: object[]) => t.client.post("/api/record-batches", { records });
    const [first, second] = created(await batch(NewRecord, { ...NewRecord, title: "Invoices, box 2" }));
    expect([first.number, second.number, second.title]).toEqual(["REC-000001", "REC-000002", "Invoices, box 2"]);
    problem(await batch(NewRecord, { ...NewRecord, departmentId: 99 }), 404);
    expect((await t.client.getOk("/api/records")).totalCount).toBe(2);
    expect(Object.keys(problem(await batch(NewRecord, { ...NewRecord, title: "" }), 400).errors)).toEqual(["records[1].title"]);
    expect(problem(await batch(), 400).errors).toEqual({ records: ["Give at least one record."] });
  });

  it("start their retention period when they are closed", async () => {
    const id = await t.api.record({ recordTypeId: Contract });
    expect((await t.api.get(id)).disposalDate).toBeNull();
    const close = (body: object) => t.client.post(`/api/records/${id}/close`, body);
    expect(ok(await close({ event: "Contract ended" }))).toMatchObject({ closedOn: Today, disposalDate: "2027-03-16" });
    expect(problem(await close({ event: "Contract ended" }), 422).code).toBe("already_closed");
    expect(ok(await t.client.post(`/api/records/${id}/reopen`)).disposalDate).toBeNull();
    expect(ok(await close({ event: "Contract ended", closedOn: "2025-02-01" })).disposalDate).toBe("2026-02-01");
    expect(await t.api.check()).toEqual(["REC-000001"]);
  });

  it("can be corrected", async () => {
    const [id = 0] = await t.api.eligible();
    const update = (changes: object) => t.client.put(`/api/records/${id}`, { ...NewRecord, ...changes });
    expect(ok(await update({ title: "Invoices 2024", departmentId: Legal }))).toMatchObject({
      title: "Invoices 2024",
      departmentCode: "LEGAL",
      status: "Eligible",
    });
    expect(ok(await update({ createdOn: "2024-05-01" }))).toMatchObject({ disposalDate: "2026-05-01", status: "Active" });
    expect(ok(await update({ recordTypeId: Contract }))).toMatchObject({ recordTypeCode: "CONTRACT", disposalDate: null });
  });

  it("are marked eligible every day, once", async () => {
    await t.api.record();
    await t.api.record({ createdOn: "2024-03-18" });
    expect(await t.api.check()).toEqual(["REC-000001"]);
    expect(await t.api.check()).toEqual([]);
    t.goToDay(2);
    expect(await t.api.check()).toEqual(["REC-000002"]);
    expect(t.events.received("RecordEligible")).toMatchObject([
      { recordNumber: "REC-000001", disposalDate: "2026-01-10" },
      { recordNumber: "REC-000002", disposalDate: "2026-03-18" },
    ]);
  });

  it("are filtered and exported", async () => {
    await t.api.record({ location: "Cellar" });
    const contract = await t.api.record({ title: "Contract 1", recordTypeId: Contract, departmentId: Legal });
    await t.api.record({ createdOn: "2025-01-10", title: '=Box "3"' });
    await t.api.hold({ recordId: contract });
    ok(await t.client.post(`/api/records/${contract}/close`, { event: "Contract ended" }));
    await t.api.check();
    const ids = async (query: string) => (await t.client.getOk(`/api/records?${query}`)).items.map((record: any) => record.id);
    expect(await ids("")).toEqual([1, 2, 3]);
    expect(await ids("search=cellar")).toEqual([1]);
    expect(await ids("search=rec-000003")).toEqual([3]);
    expect(await ids(`departmentId=${Finance}`)).toEqual([1, 3]);
    expect(await ids(`recordTypeId=${Contract}`)).toEqual([2]);
    expect(await ids("status=eligible")).toEqual([1]);
    expect(await ids("isClosed=true")).toEqual([2]);
    expect(await ids("isClosed=false")).toEqual([1, 3]);
    expect(await ids("isHeld=true")).toEqual([2]);
    expect(await ids("isHeld=false")).toEqual([1, 3]);
    expect(await ids("dueBy=2027-01-31")).toEqual([1, 3]);
    expect(await ids("page=2&pageSize=2")).toEqual([3]);
    const { headers, body } = await t.app.server.inject({ method: "GET", url: "/api/records/export?pageSize=1" });
    expect([headers["content-type"], headers["content-disposition"]]).toEqual(["text/csv", 'attachment; filename="records.csv"']);
    expect(body.split("\r\n")).toEqual([
      "Number,Title,Department,Type,Location,Created,Closed,Disposal date,Status,Holds",
      'REC-000001,"Invoices, box 1",FINANCE,INVOICE,Cellar,2024-01-10,,2026-01-10,Eligible,',
      "REC-000002,Contract 1,LEGAL,CONTRACT,,2024-01-10,2026-03-16,2027-03-16,Active,LH-000001",
      `REC-000003,"'=Box ""3""",FINANCE,INVOICE,,2025-01-10,,2027-01-10,Active,`,
      "",
    ]);
  });

  it("are reported when due, under hold, per group and per month", async () => {
    const report = (name: string) => t.client.getOk(`/api/reports/${name}`);
    const [due = 0, held = 0] = await t.api.eligible(2);
    await t.api.record({ createdOn: "2024-04-20", departmentId: Legal });
    await t.api.record({ recordTypeId: Contract, departmentId: Legal });
    await t.api.hold({ recordId: held });
    const dueRecords = async (query = "") => (await report(`due-for-disposal${query}`)).items.map((r: any) => [r.id, r.daysOverdue]);
    expect(await dueRecords()).toEqual([[due, 65]]);
    expect(await dueRecords("?by=2026-04-20")).toEqual([
      [due, 65],
      [3, 0],
    ]);
    expect(await dueRecords(`?by=2026-04-20&departmentId=${Legal}`)).toEqual([[3, 0]]);
    expect((await report("under-hold")).items).toMatchObject([{ id: held, holds: [{ number: "LH-000001", reason: "Tax audit" }] }]);
    expect((await report(`under-hold?recordTypeId=${Contract}`)).items).toEqual([]);
    expect(await report("overview")).toEqual({
      departments: [
        { id: Finance, code: "FINANCE", name: "Finance", records: 2, active: 1, eligible: 1, disposed: 0, underHold: 1 },
        { id: Legal, code: "LEGAL", name: "Legal", records: 2, active: 2, eligible: 0, disposed: 0, underHold: 0 },
      ],
      recordTypes: [
        { id: Invoice, code: "INVOICE", name: "Invoices", records: 3, active: 2, eligible: 1, disposed: 0, underHold: 1 },
        { id: Contract, code: "CONTRACT", name: "Contracts", records: 1, active: 1, eligible: 0, disposed: 0, underHold: 0 },
      ],
    });
    expect(await report("forecast?months=2")).toEqual({
      overdue: 1,
      months: [
        { month: "2026-03", records: 0 },
        { month: "2026-04", records: 1 },
      ],
      later: 0,
      withoutDate: 1,
    });
    expect((await report("forecast")).months).toHaveLength(12);
  });
});
