import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, ok, problem } from "../support/client.js";
import { Invoice, startApp, Today, type TestApp } from "../support/harness.js";

describe("disposals", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  it("are requested, approved and completed with a certificate", async () => {
    const [first = 0, second = 0] = await t.api.eligible(2);
    const response = await t.client.post("/api/disposals", { recordIds: [first, second], comment: "Yearly clean-up" });
    const disposal = created(response);
    expect(response.location).toBe(`/api/disposals/${disposal.id}`);
    expect(disposal).toMatchObject({ number: "DSP-000001", status: "Requested", comment: "Yearly clean-up", records: 2 });
    expect(problem(await t.api.step(disposal.id, "complete", { method: "Shredded" }), 409).detail).toBe(
      "Disposal cannot move from Requested to Completed.",
    );
    expect(problem(await t.client.post(`/api/disposals/${disposal.id}/approve`), 422).code).toBe("own_request");
    expect(ok(await t.api.step(disposal.id, "approve"))).toMatchObject({ status: "Approved", decidedBy: "user2" });
    t.goToDay(3);
    expect(ok(await t.api.step(disposal.id, "complete", { method: "Shredded" }))).toMatchObject({
      status: "Completed",
      completedOn: "2026-03-19",
      items: [
        { recordId: first, status: "Disposed", certificateNumber: "DSP-000001-1" },
        { recordId: second, status: "Disposed", certificateNumber: "DSP-000001-2" },
      ],
    });
    expect(t.events.received("RecordDisposed")).toMatchObject([
      { recordId: first, certificateNumber: "DSP-000001-1" },
      { recordId: second, certificateNumber: "DSP-000001-2" },
    ]);
    expect((await t.client.getOk("/api/certificates?pageSize=1")).items).toEqual([
      {
        number: "DSP-000001-1",
        recordId: first,
        recordNumber: "REC-000001",
        title: "Invoices, box 1",
        recordType: "INVOICE",
        department: "FINANCE",
        createdOn: "2024-01-10",
        disposalDate: "2026-01-10",
        disposedOn: "2026-03-19",
        approvedBy: "user2",
        disposedBy: "user2",
        method: "Shredded",
      },
    ]);
  });

  it("take only eligible records that aren't requested yet", async () => {
    const [id = 0] = await t.api.eligible();
    const active = await t.api.record({ createdOn: "2025-01-01" });
    expect(problem(await t.api.postDisposal(active), 422)).toMatchObject({
      code: "record_not_eligible",
      detail: "Record REC-000002 isn't eligible for disposal.",
    });
    problem(await t.api.postDisposal(99), 404);
    expect(problem(await t.api.postDisposal(), 400).errors).toEqual({ recordIds: ["Give at least one record."] });
    expect(problem(await t.client.post("/api/disposals", { recordIds: "all" }), 400).errors).toEqual({ recordIds: ["Must be a list."] });
    const disposal = created(await t.api.postDisposal(id));
    expect(problem(await t.api.postDisposal(id), 422).code).toBe("already_requested");
    ok(await t.api.step(disposal.id, "reject", { reason: "Still needed" }));
    expect(await t.api.status(id)).toBe("Eligible");
    created(await t.api.postDisposal(id));
  });

  it("stop at a hold, whenever it is applied", async () => {
    const [held = 0, free = 0] = await t.api.eligible(2);
    const { id } = created(await t.api.postDisposal(held, free));
    const hold = await t.api.hold({ recordId: held });
    expect(problem(await t.api.step(id, "approve"), 422)).toMatchObject({
      code: "record_on_hold",
      detail: "Record REC-000001 is under hold LH-000001.",
    });
    ok(await t.api.release(hold.id));
    expect(problem(await t.api.step(id, "approve"), 422).code).toBe("record_not_eligible");
    await t.api.check();
    ok(await t.api.step(id, "approve"));

    await t.api.hold({ recordId: held });
    const complete = () => t.api.step(id, "complete", { method: "Shredded" });
    expect(problem(await complete(), 422).code).toBe("record_on_hold");
    expect([await t.api.status(free), (await t.client.getOk("/api/certificates")).totalCount]).toEqual(["Eligible", 0]);
    expect(ok(await t.client.delete(`/api/disposals/${id}/records/${held}`)).records).toBe(1);
    expect(problem(await t.client.delete(`/api/disposals/${id}/records/${free}`), 422).code).toBe("last_record");
    ok(await complete());
    expect([await t.api.status(held), await t.api.status(free)]).toEqual(["Active", "Disposed"]);
  });

  it("stop at a hold on the whole type", async () => {
    const [id = 0] = await t.api.eligible();
    const disposal = await t.api.approved(id);
    await t.api.hold({ recordTypeId: Invoice });
    expect(problem(await t.api.step(disposal, "complete", { method: "Shredded" }), 422).code).toBe("record_on_hold");
    expect(ok(await t.api.step(disposal, "reject", { reason: "Under hold" }))).toMatchObject({
      status: "Rejected",
      rejectionReason: "Under hold",
    });
  });

  it("are filtered", async () => {
    const [first = 0, second = 0] = await t.api.eligible(2);
    await t.api.disposed(first);
    t.goToDay(4);
    created(await t.api.postDisposal(second));
    const ids = async (query: string) => (await t.client.getOk(`/api/disposals?${query}`)).items.map((disposal: any) => disposal.id);
    expect(await ids("")).toEqual([2, 1]);
    expect(await ids("status=completed")).toEqual([1]);
    expect(await ids(`recordId=${second}`)).toEqual([2]);
    expect(await ids("from=2026-03-17")).toEqual([2]);
    expect(await ids("to=2026-03-17")).toEqual([1]);
  });

  it("have certificates that are filtered and exported", async () => {
    const [first = 0, second = 0] = await t.api.eligible(2);
    await t.api.disposed(first);
    t.goToDay(4);
    await t.api.disposed(second);
    const numbers = async (query: string) => (await t.client.getOk(`/api/certificates?${query}`)).items.map((entry: any) => entry.recordId);
    expect(await numbers("")).toEqual([second, first]);
    expect(await numbers("search=rec-000001")).toEqual([first]);
    expect(await numbers("department=finance&recordType=invoice&from=2026-03-17")).toEqual([second]);
    expect(await numbers("to=2026-03-17")).toEqual([first]);
    expect(await numbers("department=legal")).toEqual([]);
    const { headers, body } = await t.app.server.inject({ method: "GET", url: "/api/certificates/export?to=2026-03-17" });
    expect(headers["content-disposition"]).toBe('attachment; filename="certificates.csv"');
    expect(body.split("\r\n")).toEqual([
      "Certificate,Record,Title,Type,Department,Created,Disposal date,Disposed on,Method,Approved by,Disposed by",
      `DSP-000001-1,REC-000001,"Invoices, box 1",INVOICE,FINANCE,2024-01-10,2026-01-10,${Today},Shredded,user2,user2`,
      "",
    ]);
  });
});
