import type { Department } from "../catalog/catalog-item.js";
import { disposalDate, type RecordType } from "../catalog/record-type.js";
import { dateOf, type DateOnly } from "../common/dates.js";
import { AggregateRoot, type DomainEvent } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Guard } from "../common/guard.js";
import { StatusTransitions } from "../common/status-transitions.js";

export const RecordStatuses = ["Active", "Eligible", "Disposed"] as const;
export type RecordStatus = (typeof RecordStatuses)[number];

export interface RecordDetails {
  title: string;
  /** Where the record itself is kept. */
  location: string | null;
  createdOn: DateOnly;
}

export interface RecordState extends RecordDetails {
  id: number;
  version: number;
  number: string;
  departmentId: number;
  recordTypeId: number;
  closedOn: DateOnly | null;
  closingEvent: string | null;
  disposalDate: DateOnly | null;
  status: RecordStatus;
  eligibleOn: DateOnly | null;
  disposedOn: DateOnly | null;
  certificateNumber: string | null;
  registeredOn: DateOnly;
  registeredBy: string;
}

interface RecordEvent extends DomainEvent {
  readonly recordId: number;
  readonly recordNumber: string;
}

export interface RecordEligible extends RecordEvent {
  readonly type: "RecordEligible";
  readonly disposalDate: DateOnly | null;
}

export interface RecordDisposed extends RecordEvent {
  readonly type: "RecordDisposed";
  readonly certificateNumber: string;
}

/** What is known about a record. The record itself is kept elsewhere. */
export class RetainedRecord extends AggregateRoot {
  static readonly TitleMaxLength = 200;
  static readonly LocationMaxLength = 200;
  static readonly EventMaxLength = 200;
  static readonly Transitions = new StatusTransitions<RecordStatus>("Record", RecordStatuses)
    .allow("Active", "Eligible")
    .allow("Eligible", "Active", "Disposed");

  readonly state: Readonly<RecordState>;
  readonly #state: RecordState;

  private constructor(state: RecordState) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
  }

  static register(
    sequence: number,
    details: RecordDetails,
    department: Department,
    type: RecordType,
    actor: string,
    now: Date,
  ): RetainedRecord {
    const record = new RetainedRecord({
      id: 0,
      version: 0,
      number: `REC-${String(sequence).padStart(6, "0")}`,
      title: "",
      location: null,
      createdOn: "",
      departmentId: department.id,
      recordTypeId: type.id,
      closedOn: null,
      closingEvent: null,
      disposalDate: null,
      status: "Active",
      eligibleOn: null,
      disposedOn: null,
      certificateNumber: null,
      registeredOn: dateOf(now),
      registeredBy: actor,
    });
    record.update(details, department, type, now);
    return record;
  }

  static restore(state: RecordState): RetainedRecord {
    return new RetainedRecord(state);
  }

  get number(): string {
    return this.#state.number;
  }

  update({ title, location, createdOn }: RecordDetails, department: Department, type: RecordType, now: Date): void {
    const { closedOn } = this.#state;
    this.ensureKept();
    ensurePast(createdOn, now);
    if (closedOn !== null && createdOn > closedOn) {
      throw new BusinessRuleError("closed_before_created", `The record was closed on ${closedOn}, so it can't be created later.`);
    }
    Object.assign(this.#state, {
      title: Guard.text(title, "Title", RetainedRecord.TitleMaxLength),
      location: Guard.optionalText(location, "Location", RetainedRecord.LocationMaxLength),
      createdOn,
      departmentId: department.id,
      recordTypeId: type.id,
    });
    this.applyRule(type, now);
  }

  /** Records the event that ends the use of the record, such as the end of a contract. */
  close(event: string, closedOn: DateOnly, type: RecordType, now: Date): void {
    this.ensureKept();
    if (this.#state.closedOn !== null) {
      throw new BusinessRuleError("already_closed", `Record ${this.number} was closed on ${this.#state.closedOn}.`);
    }
    ensurePast(closedOn, now);
    if (closedOn < this.#state.createdOn) {
      throw new BusinessRuleError(
        "closed_before_created",
        `The record was created on ${this.#state.createdOn}, so it can't be closed earlier.`,
      );
    }
    this.#state.closingEvent = Guard.text(event, "Event", RetainedRecord.EventMaxLength);
    this.#state.closedOn = closedOn;
    this.applyRule(type, now);
  }

  reopen(type: RecordType, now: Date): void {
    this.ensureKept();
    if (this.#state.closedOn === null) {
      throw new BusinessRuleError("not_closed", `Record ${this.number} isn't closed.`);
    }
    Object.assign(this.#state, { closedOn: null, closingEvent: null });
    this.applyRule(type, now);
  }

  /** Works out the disposal date again. A record that has to stay longer is no longer eligible. */
  applyRule(type: RecordType, now: Date): void {
    const { createdOn, closedOn } = this.#state;
    this.#state.disposalDate = disposalDate(type.state, createdOn, closedOn);
    if (!this.isDue(now)) {
      this.retain();
    }
  }

  isDue(now: Date): boolean {
    return this.#state.disposalDate !== null && this.#state.disposalDate <= dateOf(now);
  }

  markEligible(now: Date): void {
    if (!this.isDue(now)) {
      throw new BusinessRuleError("retention_running", `The retention period of record ${this.number} isn't over.`);
    }
    this.#moveTo("Eligible");
    this.#state.eligibleOn = dateOf(now);
    this.raise((): RecordEligible => ({ type: "RecordEligible", ...this.#about(now), disposalDate: this.#state.disposalDate }));
  }

  /** Takes back that the record is eligible, if it was. */
  retain(): void {
    if (this.#state.status === "Eligible") {
      this.#moveTo("Active");
      this.#state.eligibleOn = null;
    }
  }

  dispose(certificateNumber: string, now: Date): void {
    this.#moveTo("Disposed");
    Object.assign(this.#state, { disposedOn: dateOf(now), certificateNumber });
    this.raise((): RecordDisposed => ({ type: "RecordDisposed", ...this.#about(now), certificateNumber }));
  }

  ensureKept(): void {
    if (this.#state.status === "Disposed") {
      throw new BusinessRuleError("record_disposed", `Record ${this.number} was disposed of on ${this.#state.disposedOn}.`);
    }
  }

  #moveTo(status: RecordStatus): void {
    RetainedRecord.Transitions.ensureCanTransition(this.#state.status, status);
    this.#state.status = status;
  }

  #about(now: Date): Omit<RecordEvent, "type"> {
    return { occurredAt: now, recordId: this.id, recordNumber: this.number };
  }
}

function ensurePast(date: DateOnly, now: Date): void {
  if (date > dateOf(now)) {
    throw new BusinessRuleError("date_in_future", `${date} is still to come.`);
  }
}
