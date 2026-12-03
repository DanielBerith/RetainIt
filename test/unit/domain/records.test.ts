import { describe, expect, it } from "vitest";
import { disposalDate } from "../../../src/domain/catalog/record-type.js";
import { InvalidStatusTransitionError } from "../../../src/domain/common/errors.js";
import { recordHistory } from "../../../src/domain/records/record-history.js";
import { disposalForecast, figuresPer, type RecordGroup } from "../../../src/domain/records/retention-figures.js";
import { brokenRule, ByClosing, ByCreation, department, eligible, hold, Now, on, record, recordType, Today } from "../support/test-data.js";

describe("the disposal date", () => {
  it.each([
    [24, "2024-03-16", "2026-03-16"],
    [1, "2026-01-31", "2026-02-28"],
    [12, "2024-02-29", "2025-02-28"],
    [84, "2019-12-31", "2026-12-31"],
  ])("is %d months after a creation on %s", (retentionMonths, createdOn, expected) => {
    expect(disposalDate({ retentionMonths, trigger: "Created" }, createdOn, "2025-01-01")).toBe(expected);
  });

  it("counts from the closing event, if the type says so", () => {
    const rule = { retentionMonths: 6, trigger: "Closed" as const };
    expect(disposalDate(rule, "2020-01-01", null)).toBeNull();
    expect(disposalDate(rule, "2020-01-01", "2025-12-15")).toBe("2026-06-15");
  });
});

describe("a record type", () => {
  it.each([0, 1_201])("refuses to keep records for %d months", (retentionMonths) => {
    expect(brokenRule(() => recordType({ retentionMonths }))).toBe("out_of_range");
  });

  it("can't be used while inactive", () => {
    const type = recordType();
    type.setActive(false);
    expect(brokenRule(() => type.ensureActive())).toBe("record_type_inactive");
  });
});

describe("a record", () => {
  it("is registered with its disposal date", () => {
    expect(record(ByCreation, { title: " Invoices ", location: " ", createdOn: "2025-01-10" }).state).toMatchObject({
      title: "Invoices",
      location: null,
      departmentId: 3,
      recordTypeId: 5,
      disposalDate: "2027-01-10",
      status: "Active",
      registeredOn: Today,
      registeredBy: "user1",
    });
    expect(record(ByClosing).state.disposalDate).toBeNull();
  });

  it("needs a title and a date in the past", () => {
    expect(brokenRule(() => record(ByCreation, { title: " " }))).toBe("required");
    expect(brokenRule(() => record(ByCreation, { createdOn: "2026-03-17" }))).toBe("date_in_future");
  });

  it("is closed once, after it was created", () => {
    const r = record(ByClosing);
    expect(brokenRule(() => r.close("Contract ended", "2024-03-15", ByClosing, Now))).toBe("closed_before_created");
    expect(brokenRule(() => r.close("Contract ended", "2026-03-17", ByClosing, Now))).toBe("date_in_future");
    expect(brokenRule(() => r.close(" ", Today, ByClosing, Now))).toBe("required");
    expect(r.state).toMatchObject({ closedOn: null, disposalDate: null });
    r.close("Contract ended", "2025-06-30", ByClosing, Now);
    expect(r.state).toMatchObject({ closedOn: "2025-06-30", closingEvent: "Contract ended", disposalDate: "2027-06-30" });
    expect(brokenRule(() => r.close("Contract ended", Today, ByClosing, Now))).toBe("already_closed");
    expect(brokenRule(() => r.update({ ...r.state, createdOn: "2025-07-01" }, department(), ByClosing, Now))).toBe("closed_before_created");
  });

  it("has no disposal date again when it is reopened", () => {
    const r = record(ByClosing);
    expect(brokenRule(() => r.reopen(ByClosing, Now))).toBe("not_closed");
    r.close("Contract ended", "2024-03-16", ByClosing, Now);
    r.markEligible(Now);
    r.reopen(ByClosing, Now);
    expect(r.state).toMatchObject({ status: "Active", eligibleOn: null, closedOn: null, closingEvent: null, disposalDate: null });
  });

  it("becomes eligible on its disposal date", () => {
    const r = record(ByCreation, { createdOn: "2024-03-17" });
    expect(brokenRule(() => r.markEligible(Now))).toBe("retention_running");
    r.markEligible(on("2026-03-17"));
    expect(r.state).toMatchObject({ status: "Eligible", eligibleOn: "2026-03-17" });
    expect(r.dequeueEvents()).toEqual([
      { type: "RecordEligible", occurredAt: on("2026-03-17"), recordId: r.id, recordNumber: r.number, disposalDate: "2026-03-17" },
    ]);
    expect(() => r.markEligible(on("2026-03-18"))).toThrow(InvalidStatusTransitionError);
  });

  it("has to stay when its retention gets longer", () => {
    const r = eligible();
    r.applyRule(recordType({ retentionMonths: 12 }), Now);
    expect(r.state).toMatchObject({ status: "Eligible", disposalDate: "2025-03-16" });
    r.applyRule(recordType({ retentionMonths: 25 }), Now);
    expect(r.state).toMatchObject({ status: "Active", disposalDate: "2026-04-16", eligibleOn: null });
  });

  it("is disposed of only when eligible, and doesn't change after that", () => {
    expect(() => record().dispose("DSP-000001-1", Now)).toThrow("Record cannot move from Active to Disposed.");
    const r = eligible();
    r.dispose("DSP-000001-1", Now);
    expect(r.state).toMatchObject({ status: "Disposed", disposedOn: Today, certificateNumber: "DSP-000001-1" });
    expect(r.dequeueEvents()).toMatchObject([{ type: "RecordDisposed", recordId: r.id, certificateNumber: "DSP-000001-1" }]);
    expect(brokenRule(() => r.update({ ...r.state }, department(), ByCreation, Now))).toBe("record_disposed");
    expect(brokenRule(() => r.close("Ended", Today, ByCreation, Now))).toBe("record_disposed");
    expect(brokenRule(() => r.reopen(ByCreation, Now))).toBe("record_disposed");
    r.retain();
    expect(r.state.status).toBe("Disposed");
  });
});

describe("the history of a record", () => {
  it("has its events and holds in order", () => {
    const r = record(ByCreation, { location: "Shelf 1" });
    r.close("Paid", "2024-06-01", ByCreation, Now);
    const single = hold({ recordId: r.id }, "2026-03-18");
    single.release("No longer needed", "user3", on("2026-03-20"));
    r.markEligible(on("2026-03-21"));
    r.dispose("DSP-000001-1", on("2026-03-25"));
    expect(recordHistory(r, [single]).map((entry) => [entry.on, entry.what, entry.text])).toEqual([
      ["2024-03-16", "Created", null],
      ["2024-06-01", "Closed", "Paid"],
      ["2026-03-16", "Registered", "Shelf 1"],
      ["2026-03-18", `Hold ${single.state.number} applied`, "Tax audit"],
      ["2026-03-20", `Hold ${single.state.number} released`, "No longer needed"],
      ["2026-03-21", "Eligible for disposal", null],
      ["2026-03-25", "Disposed", "DSP-000001-1"],
    ]);
  });

  it("leaves out holds on its type from before or after its time", () => {
    const r = eligible();
    const [before, during, after] = ["2026-01-01", "2026-02-01", "2026-04-01"].map((date) => hold({ recordTypeId: 5 }, date));
    before?.release("Finished", "user3", on("2026-03-01"));
    during?.release("Finished", "user3", on("2026-03-17"));
    r.dispose("DSP-000001-1", on("2026-03-25"));
    const holds = [before, during, after].flatMap((h) => h ?? []);
    expect(recordHistory(r, holds).filter((entry) => entry.what.startsWith("Hold"))).toEqual([
      { on: "2026-03-16", what: `Hold ${during?.state.number} applied`, text: "Tax audit" },
      { on: "2026-03-17", what: `Hold ${during?.state.number} released`, text: "Finished" },
    ]);
  });
});

describe("retention figures", () => {
  const group = (departmentId: number, recordTypeId: number, records: number, rest: Partial<RecordGroup> = {}): RecordGroup => ({
    departmentId,
    recordTypeId,
    status: "Active",
    isHeld: false,
    records,
    ...rest,
  });
  const groups = [
    group(2, 5, 3),
    group(1, 5, 4, { status: "Eligible" }),
    group(1, 6, 2, { isHeld: true }),
    group(2, 6, 1, { status: "Disposed" }),
  ];

  it("count records per department and type", () => {
    expect(figuresPer("departmentId", groups)).toEqual([
      { id: 1, records: 6, active: 2, eligible: 4, disposed: 0, underHold: 2 },
      { id: 2, records: 4, active: 3, eligible: 0, disposed: 1, underHold: 0 },
    ]);
    expect(figuresPer("recordTypeId", groups).map((line) => [line.id, line.records])).toEqual([
      [5, 7],
      [6, 3],
    ]);
  });

  it("show when records can go", () => {
    const dates = [
      { disposalDate: "2026-02-28", records: 5 },
      { disposalDate: "2026-03-01", records: 1 },
      { disposalDate: "2026-03-31", records: 2 },
      { disposalDate: "2026-05-15", records: 4 },
      { disposalDate: "2026-06-01", records: 6 },
      { disposalDate: null, records: 7 },
    ];
    expect(disposalForecast(dates, Today, 3)).toEqual({
      overdue: 5,
      months: [
        { month: "2026-03", records: 3 },
        { month: "2026-04", records: 0 },
        { month: "2026-05", records: 4 },
      ],
      later: 6,
      withoutDate: 7,
    });
  });
});
