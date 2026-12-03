import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fieldErrors, ok, problem } from "../support/client.js";
import { Invoice, NewRecord, startApp, type TestApp } from "../support/harness.js";

describe("the audit trail", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  async function audit(query: string): Promise<any[]> {
    return (await t.client.getOk(`/api/audit?${query}&pageSize=100`)).items;
  }

  it("records every status of a record and its disposal", async () => {
    const [id = 0] = await t.api.eligible();
    const disposal = await t.api.disposed(id);
    expect((await audit(`entityType=Record&entityId=${id}`)).map((e) => [e.summary, e.actor])).toEqual([
      ["Status changed from Eligible to Disposed", "user2"],
      ["Status changed from Active to Eligible", "user1"],
      ["Record created", "user1"],
    ]);
    expect((await audit(`entityType=Disposal&entityId=${disposal}`)).map((e) => e.summary)).toEqual([
      "Status changed from Approved to Completed",
      "Status changed from Requested to Approved",
      "Disposal created",
    ]);
    const [entry] = await audit("entityType=CertificateEntry");
    expect(entry.changes).toMatchObject({ disposalId: disposal, recordId: id, number: "DSP-000001-1" });
  });

  it("records a hold and what it did to the records", async () => {
    const [id = 0] = await t.api.eligible();
    await t.api.as("user3").hold({ recordTypeId: Invoice });
    expect((await audit("actor=user3")).map((e) => [e.entityType, e.summary]).sort()).toEqual([
      ["LegalHold", "LegalHold created"],
      ["Record", "Status changed from Eligible to Active"],
    ]);
    ok(await t.api.as("user3").release(1));
    expect((await audit("entityType=LegalHold&action=updated"))[0].summary).toBe("Status changed from Applied to Released");
    expect(await audit(`entityType=Record&entityId=${id}`)).toHaveLength(3);
  });

  it("records changed details and nothing else from the request", async () => {
    const id = await t.api.record();
    ok(await t.client.put(`/api/records/${id}`, { ...NewRecord, title: "Invoices 2024", colour: "red" }));
    const [entry] = await audit("entityType=Record&action=updated");
    expect(entry).toMatchObject({ summary: "Changed title", changes: { title: { from: "Invoices, box 1", to: "Invoices 2024" } } });
  });

  it("filters by actor and time, and checks its filters", async () => {
    await t.api.record();
    t.goToDay(2);
    await t.api.as("user8").record();
    expect(await audit("actor=USER8")).toHaveLength(1);
    expect((await audit("from=2026-03-17")).map((e) => e.actor)).toEqual(["user8"]);
    expect((await audit("entityType=Record&to=2026-03-17")).map((e) => e.actor)).toEqual(["user1"]);
    expect(fieldErrors(problem(await t.client.get("/api/audit?from=2026-03-20&to=2026-03-10"), 400), "to")).toEqual([
      "Must be on or after from.",
    ]);
  });

  it("calls a request without an actor anonymous", async () => {
    const response = await t.app.server.inject({ method: "POST", url: "/api/departments", payload: { code: "STAFF", name: "Staff" } });
    expect(response.statusCode).toBe(201);
    expect((await audit("actor=anonymous")).map((e) => e.summary)).toEqual(["Department created"]);
  });
});
