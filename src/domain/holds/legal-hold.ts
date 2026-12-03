import { dateOf, type DateOnly } from "../common/dates.js";
import { AggregateRoot, type DomainEvent } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Guard } from "../common/guard.js";
import { StatusTransitions } from "../common/status-transitions.js";
import type { RetainedRecord } from "../records/record.js";

export const HoldStatuses = ["Applied", "Released"] as const;
export type HoldStatus = (typeof HoldStatuses)[number];

/** A single record, or every record of a type. */
export interface HoldTarget {
  recordId: number | null;
  recordTypeId: number | null;
}

export interface HoldState extends HoldTarget {
  id: number;
  version: number;
  number: string;
  reason: string;
  status: HoldStatus;
  appliedOn: DateOnly;
  appliedBy: string;
  releasedOn: DateOnly | null;
  releasedBy: string | null;
  releaseReason: string | null;
}

interface HoldEvent extends DomainEvent, HoldTarget {
  readonly holdId: number;
  readonly holdNumber: string;
  readonly reason: string;
}

export interface HoldApplied extends HoldEvent {
  readonly type: "HoldApplied";
}

export interface HoldReleased extends HoldEvent {
  readonly type: "HoldReleased";
}

export class LegalHold extends AggregateRoot {
  static readonly ReasonMaxLength = 500;
  static readonly Transitions = new StatusTransitions<HoldStatus>("Hold", HoldStatuses).allow("Applied", "Released");

  readonly state: Readonly<HoldState>;
  readonly #state: HoldState;

  private constructor(state: HoldState) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
  }

  static place(sequence: number, { recordId, recordTypeId }: HoldTarget, reason: string, actor: string, now: Date): LegalHold {
    if ((recordId === null) === (recordTypeId === null)) {
      throw new BusinessRuleError("one_target", "A hold is on one record or on one record type.");
    }
    const hold = new LegalHold({
      id: 0,
      version: 0,
      number: `LH-${String(sequence).padStart(6, "0")}`,
      recordId,
      recordTypeId,
      reason: Guard.text(reason, "Reason", LegalHold.ReasonMaxLength),
      status: "Applied",
      appliedOn: dateOf(now),
      appliedBy: actor,
      releasedOn: null,
      releasedBy: null,
      releaseReason: null,
    });
    hold.raise((): HoldApplied => ({ type: "HoldApplied", ...hold.#about(now), reason: hold.state.reason }));
    return hold;
  }

  static restore(state: HoldState): LegalHold {
    return new LegalHold(state);
  }

  release(reason: string, actor: string, now: Date): void {
    const releaseReason = Guard.text(reason, "Reason", LegalHold.ReasonMaxLength);
    LegalHold.Transitions.ensureCanTransition(this.#state.status, "Released");
    Object.assign(this.#state, { status: "Released", releasedOn: dateOf(now), releasedBy: actor, releaseReason });
    this.raise((): HoldReleased => ({ type: "HoldReleased", ...this.#about(now), reason: releaseReason }));
  }

  isOn(record: RetainedRecord): boolean {
    const { status, recordId, recordTypeId } = this.#state;
    const isTarget = recordId === null ? recordTypeId === record.state.recordTypeId : recordId === record.id;
    return isTarget && status === "Applied" && record.state.status !== "Disposed";
  }

  #about(now: Date): Omit<HoldEvent, "type" | "reason"> {
    const { number, recordId, recordTypeId } = this.#state;
    return { occurredAt: now, holdId: this.id, holdNumber: number, recordId, recordTypeId };
  }
}

export function holdsOn(record: RetainedRecord, holds: readonly LegalHold[]): LegalHold[] {
  return holds.filter((hold) => hold.isOn(record));
}
