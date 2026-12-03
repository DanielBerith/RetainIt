import { describe, expect, it } from "vitest";
import { InvalidStatusTransitionError } from "../../../src/domain/common/errors.js";
import {
  certificateLine,
  Disposal,
  DisposalStatuses,
  ensureDisposable,
  type DisposalStatus,
} from "../../../src/domain/disposals/disposal.js";
import { holdsOn } from "../../../src/domain/holds/legal-hold.js";
import { brokenRule, ByClosing, ByCreation, department, eligible, hold, Now, record, Today } from "../support/test-data.js";

describe("a legal hold", () => {
  it("is on one record or on a type", () => {
    expect(brokenRule(() => hold({}))).toBe("one_target");
    expect(brokenRule(() => hold({ recordId: 1, recordTypeId: 5 }))).toBe("one_target");
    const h = hold({ recordId: 1 });
    expect(h.state).toMatchObject({ recordId: 1, recordTypeId: null, reason: "Tax audit", status: "Applied", appliedBy: "user3" });
    expect(h.dequeueEvents()).toMatchObject([{ type: "HoldApplied", holdId: h.id, recordId: 1, reason: "Tax audit" }]);
  });

  it("is released once, with a reason", () => {
    const h = hold({ recordTypeId: 5 });
    h.dequeueEvents();
    expect(brokenRule(() => h.release(" ", "user3", Now))).toBe("required");
    h.release("The audit is finished", "user4", Now);
    expect(h.state).toMatchObject({ status: "Released", releasedOn: Today, releasedBy: "user4", releaseReason: "The audit is finished" });
    expect(h.dequeueEvents()).toMatchObject([{ type: "HoldReleased", recordTypeId: 5, reason: "The audit is finished" }]);
    expect(() => h.release("Again", "user4", Now)).toThrow(InvalidStatusTransitionError);
  });

  it("keeps the records it is on, until it is released", () => {
    const [one, other, elsewhere] = [record(), record(), record(ByClosing)];
    const [single, type] = [hold({ recordId: one.id }), hold({ recordTypeId: 5 })];
    expect(holdsOn(one, [single, type])).toEqual([single, type]);
    expect(holdsOn(other, [single, type])).toEqual([type]);
    expect(holdsOn(elsewhere, [single, type])).toEqual([]);
    type.release("Finished", "user3", Now);
    expect(holdsOn(other, [single, type])).toEqual([]);
  });

  it("isn't on a record that is gone", () => {
    const gone = eligible();
    gone.dispose("DSP-000001-1", Now);
    expect(holdsOn(gone, [hold({ recordTypeId: 5 })])).toEqual([]);
  });
});

describe("a disposal", () => {
  const request = (...records: ReturnType<typeof record>[]) => Disposal.request(7, records, "Yearly clean-up", "user1", Now);

  const moves: Record<Exclude<DisposalStatus, "Requested">, (d: Disposal) => void> = {
    Approved: (d) => d.approve("user2", Now),
    Rejected: (d) => d.reject("Still needed", "user2", Now),
    Completed: (d) => void d.complete("Shredded", [], "user1", Now),
  };
  const paths: Record<DisposalStatus, (keyof typeof moves)[]> = {
    Requested: [],
    Approved: ["Approved"],
    Rejected: ["Rejected"],
    Completed: ["Approved", "Completed"],
  };
  const allowed: Record<DisposalStatus, string[]> = {
    Requested: ["Approved", "Rejected"],
    Approved: ["Rejected", "Completed"],
    Rejected: [],
    Completed: [],
  };
  const at = (status: DisposalStatus, ...records: ReturnType<typeof record>[]) => {
    const d = request(...records);
    paths[status].forEach((step) => moves[step](d));
    return d;
  };

  describe.each(DisposalStatuses)("that is %s", (from) => {
    it.each(Object.keys(moves) as (keyof typeof moves)[])("%s", (to) => {
      const d = at(from);
      if (allowed[from].includes(to)) {
        moves[to](d);
        expect(d.state.status).toBe(to);
      } else {
        expect(() => moves[to](d)).toThrow(InvalidStatusTransitionError);
        expect(d.state.status).toBe(from);
      }
    });
  });

  it("is approved by somebody else", () => {
    const d = request(eligible());
    expect(brokenRule(() => d.approve("USER1", Now))).toBe("own_request");
    d.approve("user2", Now);
    expect(d.state).toMatchObject({ number: "DSP-000007", status: "Approved", decidedBy: "user2", decidedOn: Today });
  });

  it("can leave out a record, but not the last one", () => {
    const [first, second] = [eligible(), eligible()];
    const d = at("Approved", first, second);
    expect(brokenRule(() => d.remove(99_999))).toBe("not_in_disposal");
    d.remove(first.id);
    expect(d.items.map((item) => item.recordId)).toEqual([second.id]);
    expect(brokenRule(() => d.remove(second.id))).toBe("last_record");
    expect(brokenRule(() => at("Completed", first, second).remove(first.id))).toBe("disposal_finished");
  });

  it("writes a certificate entry per record", () => {
    const records = [eligible(), eligible()];
    const d = at("Approved", ...records);
    const lines = records.map((r) => certificateLine(r, ByCreation, department()));
    expect(brokenRule(() => d.complete(" ", lines, "user1", Now))).toBe("required");
    expect(d.complete("Shredded", lines, "user1", Now).map((entry) => entry.state)).toEqual(
      records.map((r, i) => ({
        number: `DSP-000007-${i + 1}`,
        recordId: r.id,
        recordNumber: r.number,
        title: "Invoices, box 1",
        recordType: "INVOICE",
        department: "FINANCE",
        createdOn: "2024-03-16",
        disposalDate: Today,
      })),
    );
    expect(d.state).toMatchObject({ status: "Completed", completedOn: Today, completedBy: "user1", method: "Shredded" });
  });

  it("is refused for a record that isn't eligible or is under hold", () => {
    const r = eligible();
    ensureDisposable(r, []);
    expect(() => ensureDisposable(r, [hold({ recordId: r.id })])).toThrow(/is under hold LH-/);
    expect(brokenRule(() => ensureDisposable(r, [hold({ recordTypeId: 5 })]))).toBe("record_on_hold");
    expect(brokenRule(() => ensureDisposable(record(), []))).toBe("record_not_eligible");
  });
});
