import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fieldErrors, problem } from "../support/client.js";
import { startApp, type TestApp } from "../support/harness.js";

describe("problem responses", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it.each([
    "/api/departments/99999",
    "/api/record-types/99999",
    "/api/records/99999",
    "/api/records/99999/history",
    "/api/records/abc",
    "/api/holds/99999",
    "/api/disposals/99999",
  ])("say %s was not found", async (url) => {
    expect(problem(await t.client.get(url), 404).detail).toMatch(/was not found\.$/);
  });

  it("say no endpoint answers an unknown route", async () => {
    expect(problem(await t.client.get("/api/nothing-here"), 404).detail).toBe("No endpoint answers GET /api/nothing-here.");
  });

  it.each([
    ["/api/records", '{"title":'],
    ["/api/disposals", "[1,2]"],
  ])("call an unreadable body sent to %s a bad request", async (url, payload) => {
    problem(await t.client.raw("POST", url, payload), 400);
  });

  it("refuse a body that is not JSON", async () => {
    problem(await t.client.raw("POST", "/api/holds", "recordId=1", "application/x-www-form-urlencoded"), 415);
  });

  it.each([
    ["/api/departments?isActive=maybe", "isActive"],
    ["/api/records?status=Lost", "status"],
    ["/api/records?dueBy=2026-02-30", "dueBy"],
    ["/api/records/export?isHeld=perhaps", "isHeld"],
    ["/api/holds?status=Lost", "status"],
    ["/api/disposals?from=2026-03-02&to=2026-03-01", "to"],
    ["/api/certificates?from=2026-03-02&to=2026-03-01", "to"],
    ["/api/reports/due-for-disposal?by=soon", "by"],
    ["/api/reports/under-hold?pageSize=101", "pageSize"],
    ["/api/reports/forecast?months=61", "months"],
    ["/api/audit?action=Moved", "action"],
  ])("name the field of a wrong filter in %s", async (url, field) => {
    expect(fieldErrors(problem(await t.client.get(url), 400), field)).not.toEqual([]);
  });

  it("give a code and a message for a broken rule", async () => {
    expect(problem(await t.api.postRecord({ createdOn: "2026-04-01" }), 422)).toMatchObject({
      status: 422,
      title: "A business rule was broken.",
      code: "date_in_future",
      detail: "2026-04-01 is still to come.",
    });
  });
});
