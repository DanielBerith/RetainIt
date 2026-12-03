import type { Department } from "../catalog/catalog-item.js";
import type { RecordType } from "../catalog/record-type.js";
import { dateOf, type DateOnly } from "../common/dates.js";
import { AggregateRoot, Entity } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Guard } from "../common/guard.js";
import { StatusTransitions } from "../common/status-transitions.js";
import { holdsOn, type LegalHold } from "../holds/legal-hold.js";
import type { RetainedRecord } from "../records/record.js";

export const DisposalStatuses = ["Requested", "Approved", "Rejected", "Completed"] as const;
export type DisposalStatus = (typeof DisposalStatuses)[number];

export interface DisposalState {
  id: number;
  version: number;
  number: string;
  status: DisposalStatus;
  comment: string | null;
  requestedOn: DateOnly;
  requestedBy: string;
  decidedOn: DateOnly | null;
  decidedBy: string | null;
  rejectionReason: string | null;
  completedOn: DateOnly | null;
  completedBy: string | null;
  /** How the records were destroyed. */
  method: string | null;
}

export class DisposalItem extends Entity {
  readonly recordId: number;

  constructor(id: number, recordId: number) {
    super(id);
    this.recordId = recordId;
  }
}

export interface CertificateLine {
  number: string;
  recordId: number;
  recordNumber: string;
  title: string;
  recordType: string;
  department: string;
  createdOn: DateOnly;
  disposalDate: DateOnly | null;
}

/** What a record was when it was destroyed. */
export class CertificateEntry extends Entity {
  readonly state: Readonly<CertificateLine>;

  constructor(id: number, state: CertificateLine) {
    super(id);
    this.state = state;
  }
}

/** Records that are destroyed together, once somebody else approved it. */
export class Disposal extends AggregateRoot {
  static readonly MaxRecords = 500;
  static readonly CommentMaxLength = 500;
  static readonly MethodMaxLength = 200;
  static readonly Transitions = new StatusTransitions<DisposalStatus>("Disposal", DisposalStatuses)
    .allow("Requested", "Approved", "Rejected")
    .allow("Approved", "Rejected", "Completed");

  readonly state: Readonly<DisposalState>;
  readonly #state: DisposalState;
  readonly #items: DisposalItem[];
  readonly #certificate: CertificateEntry[];

  private constructor(state: DisposalState, items: readonly DisposalItem[], certificate: readonly CertificateEntry[]) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
    this.#items = [...items];
    this.#certificate = [...certificate];
  }

  static request(sequence: number, records: readonly RetainedRecord[], comment: string | null, actor: string, now: Date): Disposal {
    const state: DisposalState = {
      id: 0,
      version: 0,
      number: `DSP-${String(sequence).padStart(6, "0")}`,
      status: "Requested",
      comment: Guard.optionalText(comment, "Comment", Disposal.CommentMaxLength),
      requestedOn: dateOf(now),
      requestedBy: actor,
      decidedOn: null,
      decidedBy: null,
      rejectionReason: null,
      completedOn: null,
      completedBy: null,
      method: null,
    };
    const items = records.map((record) => new DisposalItem(0, record.id));
    return new Disposal(state, items, []);
  }

  static restore(state: DisposalState, items: readonly DisposalItem[], certificate: readonly CertificateEntry[]): Disposal {
    return new Disposal(state, items, certificate);
  }

  get items(): readonly DisposalItem[] {
    return this.#items;
  }

  get certificate(): readonly CertificateEntry[] {
    return this.#certificate;
  }

  approve(actor: string, now: Date): void {
    Disposal.Transitions.ensureCanTransition(this.#state.status, "Approved");
    if (actor.toLowerCase() === this.#state.requestedBy.toLowerCase()) {
      throw new BusinessRuleError("own_request", "Somebody else has to approve the disposal.");
    }
    Object.assign(this.#state, { status: "Approved", decidedOn: dateOf(now), decidedBy: actor });
  }

  /** Also takes back an approval, as long as nothing was destroyed. */
  reject(reason: string, actor: string, now: Date): void {
    const rejectionReason = Guard.text(reason, "Reason", Disposal.CommentMaxLength);
    Disposal.Transitions.ensureCanTransition(this.#state.status, "Rejected");
    Object.assign(this.#state, { status: "Rejected", decidedOn: dateOf(now), decidedBy: actor, rejectionReason });
  }

  /** Leaves one record out, so the others can go. */
  remove(recordId: number): void {
    const { number, status } = this.#state;
    const index = this.#items.findIndex((item) => item.recordId === recordId);
    if (Disposal.Transitions.isFinal(status)) {
      throw new BusinessRuleError("disposal_finished", `Disposal ${number} can't change any more.`);
    }
    if (index < 0) {
      throw new BusinessRuleError("not_in_disposal", `The record isn't part of disposal ${number}.`);
    }
    if (this.#items.length === 1) {
      throw new BusinessRuleError("last_record", `It is the only record of disposal ${number}. Reject the disposal instead.`);
    }
    this.#items.splice(index, 1);
  }

  /** Writes the certificate, with an entry for every record. */
  complete(method: string, lines: readonly Omit<CertificateLine, "number">[], actor: string, now: Date): readonly CertificateEntry[] {
    const text = Guard.text(method, "Method", Disposal.MethodMaxLength);
    Disposal.Transitions.ensureCanTransition(this.#state.status, "Completed");
    Object.assign(this.#state, { status: "Completed", completedOn: dateOf(now), completedBy: actor, method: text });
    this.#certificate.push(...lines.map((line, i) => new CertificateEntry(0, { number: `${this.#state.number}-${i + 1}`, ...line })));
    return this.#certificate;
  }
}

/** Nothing under a hold is destroyed, whatever was approved before. */
export function ensureDisposable(record: RetainedRecord, holds: readonly LegalHold[]): void {
  const [hold] = holdsOn(record, holds);
  if (hold) {
    throw new BusinessRuleError("record_on_hold", `Record ${record.number} is under hold ${hold.state.number}.`);
  }
  if (record.state.status !== "Eligible") {
    throw new BusinessRuleError("record_not_eligible", `Record ${record.number} isn't eligible for disposal.`);
  }
}

export function certificateLine({ id, state }: RetainedRecord, type: RecordType, department: Department): Omit<CertificateLine, "number"> {
  return {
    recordId: id,
    recordNumber: state.number,
    title: state.title,
    recordType: type.code,
    department: department.code,
    createdOn: state.createdOn,
    disposalDate: state.disposalDate,
  };
}
