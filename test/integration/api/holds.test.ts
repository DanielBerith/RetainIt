import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, ok, problem } from "../support/client.js";
import { Contract, Invoice, NewRecord, startApp, Today, type TestApp } from "../support/harness.js";

describe("legal holds", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  it("keep a single record", async () => {
    const [id = 0, other = 0] = await t.api.eligible(2);
    const response = await t.api.as("user3").postHold({ recordId: id });
    const hold = created(response);
    expect(response.location).toBe(`/api/holds/${hold.id}`);
    expect(hold).toMatchObject({
      number: "LH-000001",
      target: "REC-000001",
      records: 1,
      reason: "Tax audit",
      status: "Applied",
      appliedBy: "user3",
    });
    expect(await t.client.getOk(`/api/holds/${hold.id}`)).toEqual(hold);
    expect([await t.api.status(id), await t.api.status(other)]).toEqual(["Active", "Eligible"]);
    expect(await t.api.check()).toEqual([]);
    expect(t.events.received("HoldApplied")).toMatchObject([{ holdNumber: "LH-000001", recordId: id, recordTypeId: null }]);
  });

  it("keep every record of a type, also new ones", async () => {
    const [first = 0] = await t.api.eligible();
    const hold = await t.api.hold({ recordTypeId: Invoice });
    expect(hold).toMatchObject({ target: "INVOICE", records: 1 });
    const second = await t.api.record();
    expect(await t.api.check()).toEqual([]);
    expect((await t.api.get(second)).holds).toEqual([{ id: hold.id, number: "LH-000001", reason: "Tax audit", appliedOn: Today }]);
    expect((await t.client.getOk(`/api/holds/${hold.id}`)).records).toBe(2);
    expect(await t.api.status(first)).toBe("Active");
  });

  it("let records go again once the last one is released", async () => {
    const [id = 0] = await t.api.eligible();
    const single = await t.api.hold({ recordId: id });
    const type = await t.api.hold({ recordTypeId: Invoice });
    expect(ok(await t.api.release(single.id))).toMatchObject({
      status: "Released",
      releasedOn: Today,
      releaseReason: "The audit is finished",
      records: 0,
    });
    expect(await t.api.check()).toEqual([]);
    expect(ok(await t.api.release(type.id)).records).toBe(0);
    expect(await t.api.status(id)).toBe("Active");
    expect(await t.api.check()).toEqual(["REC-000001"]);
    expect(problem(await t.api.release(single.id), 409).detail).toBe("Hold cannot move from Released to Released.");
    expect(t.events.received("HoldReleased")).toMatchObject([{ holdId: single.id }, { holdId: type.id, recordTypeId: Invoice }]);
    expect((await t.client.getOk(`/api/records/${id}/history`)).map((entry: any) => entry.what)).toEqual([
      "Created",
      "Registered",
      "Hold LH-000001 applied",
      "Hold LH-000001 released",
      "Hold LH-000002 applied",
      "Hold LH-000002 released",
      "Eligible for disposal",
    ]);
  });

  it("can't be escaped by changing the type of a record", async () => {
    const id = await t.api.record();
    await t.api.hold({ recordTypeId: Invoice });
    const change = (changes: object) => t.client.put(`/api/records/${id}`, { ...NewRecord, ...changes });
    expect(problem(await change({ recordTypeId: Contract }), 422).code).toBe("record_on_hold");
    ok(await change({ title: "Invoices 2024" }));
  });

  it("also keep a record that gets a type under hold", async () => {
    const [id = 0] = await t.api.eligible();
    created(await t.client.post("/api/record-types", { code: "RECEIPT", name: "Receipts", retentionMonths: 12, trigger: "Created" }));
    await t.api.hold({ recordTypeId: 3 });
    expect(ok(await t.client.put(`/api/records/${id}`, { ...NewRecord, recordTypeId: 3 }))).toMatchObject({
      status: "Active",
      holds: [{ number: "LH-000001" }],
    });
  });

  it("need one target that is still there", async () => {
    const [id = 0] = await t.api.eligible();
    await t.api.disposed(id);
    expect(problem(await t.api.postHold({ recordId: id }), 422).code).toBe("record_disposed");
    problem(await t.api.postHold({ recordId: 99 }), 404);
    problem(await t.api.postHold({ recordTypeId: 99 }), 404);
    expect(problem(await t.api.postHold({}), 400).errors).toEqual({ recordId: ["Give either a record or a record type."] });
    problem(await t.api.postHold({ recordId: id, recordTypeId: Invoice }), 400);
  });

  it("are filtered", async () => {
    const id = await t.api.record();
    await t.api.hold({ recordId: id });
    const type = await t.api.hold({ recordTypeId: Contract });
    ok(await t.api.release(type.id));
    const numbers = async (query: string) => (await t.client.getOk(`/api/holds?${query}`)).items.map((hold: any) => hold.id);
    expect(await numbers("")).toEqual([2, 1]);
    expect(await numbers("status=applied")).toEqual([1]);
    expect(await numbers(`recordId=${id}`)).toEqual([1]);
    expect(await numbers(`recordTypeId=${Contract}`)).toEqual([2]);
    expect(await numbers("search=lh-000002")).toEqual([2]);
    expect(await numbers("pageSize=1&page=2")).toEqual([1]);
  });
});
