import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApp, type TestApp } from "../support/harness.js";

describe("requests at the same moment", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  const statuses = (responses: { status: number }[]) => responses.map((response) => response.status).sort();

  it("request and complete a disposal once", async () => {
    const [id = 0] = await t.api.eligible();
    expect(statuses(await Promise.all([t.api.postDisposal(id), t.api.postDisposal(id)]))).toEqual([201, 422]);
    await t.api.step(1, "approve");
    const complete = () => t.api.step(1, "complete", { method: "Shredded" });
    expect(statuses(await Promise.all([complete(), complete()]))).toEqual([200, 409]);
    expect((await t.client.getOk("/api/certificates")).totalCount).toBe(1);
  });

  it("never dispose of a record and hold it", async () => {
    const [id = 0] = await t.api.eligible();
    const disposal = await t.api.approved(id);
    const [hold, completed] = await Promise.all([
      t.api.postHold({ recordId: id }),
      t.api.step(disposal, "complete", { method: "Shredded" }),
    ]);
    expect([hold.status, completed.status].sort()).toEqual(hold.status === 201 ? [201, 422] : [200, 422]);
  });

  it("number records without gaps", async () => {
    const responses = await Promise.all([t.api.postRecord(), t.api.postRecord(), t.api.postRecord()]);
    expect(responses.map((response) => response.body.number).sort()).toEqual(["REC-000001", "REC-000002", "REC-000003"]);
  });
});
