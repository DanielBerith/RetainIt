import { buildApp, type App } from "../../../src/api/app.js";
import { addDays } from "../../../src/domain/common/dates.js";
import { applyMigrations, openDatabase } from "../../../src/infrastructure/persistence/database.js";
import { seedSampleData } from "../../../src/infrastructure/seeding/sample-data.js";
import { ManualClock } from "../../../src/infrastructure/time/clocks.js";
import { created, EventRecorder, ok, TestClient, type ApiResponse } from "./client.js";

/** Monday 16 March 2026, 09:00 UTC. */
export const StartTime = new Date("2026-03-16T09:00:00Z");
export const Today = "2026-03-16";
export const EventTypes = ["RecordEligible", "HoldApplied", "HoldReleased", "RecordDisposed"] as const;

/** Departments and record types of the test data. Invoices are kept for two years, contracts for one year after they end. */
export const [Finance, Legal] = [1, 2];
export const [Invoice, Contract] = [1, 2];

export interface TestApp {
  app: App;
  clock: ManualClock;
  client: TestClient;
  api: RetentionApi;
  events: EventRecorder;
  /** Moves to the morning <days> days after the start. */
  goToDay(days: number): void;
  close(): Promise<void>;
}

/** The API on an in-memory database of its own, with a clock that moves only when told to. */
export async function startApp(options: { seed?: boolean; now?: string } = {}): Promise<TestApp> {
  const database = openDatabase(":memory:");
  applyMigrations(database);
  const clock = new ManualClock(options.now ? new Date(options.now) : StartTime);
  const app = buildApp({ database, clock });
  if (options.seed) {
    await seedSampleData(app.servicesAt, clock);
  } else {
    await addCatalog(app);
  }
  const events = new EventRecorder();
  for (const type of EventTypes) {
    app.events.register(type, events.handle);
  }
  await app.server.ready();
  const client = new TestClient(app.server);
  const goToDay = (days: number) => clock.set(new Date(`${addDays(Today, days)}T09:00:00Z`));
  return { app, clock, client, api: new RetentionApi(client), events, goToDay, close: () => app.server.close() };
}

async function addCatalog({ services: { departments, recordTypes } }: App): Promise<void> {
  await departments.create("setup", { code: "FINANCE", name: "Finance" });
  await departments.create("setup", { code: "LEGAL", name: "Legal" });
  await recordTypes.create("setup", { code: "INVOICE", name: "Invoices", retentionMonths: 24, trigger: "Created" });
  await recordTypes.create("setup", { code: "CONTRACT", name: "Contracts", retentionMonths: 12, trigger: "Closed" });
}

export const NewRecord = { title: "Invoices, box 1", departmentId: Finance, recordTypeId: Invoice, createdOn: "2024-01-10" };

/** Shortcuts for records, holds and disposals over HTTP. */
export class RetentionApi {
  readonly client: TestClient;

  constructor(client: TestClient) {
    this.client = client;
  }

  as(actor: string): RetentionApi {
    return new RetentionApi(this.client.as(actor));
  }

  postRecord(overrides: Record<string, unknown> = {}): Promise<ApiResponse> {
    return this.client.post("/api/records", { ...NewRecord, ...overrides });
  }

  async record(overrides: Record<string, unknown> = {}): Promise<number> {
    return created(await this.postRecord(overrides)).id;
  }

  get(recordId: number): Promise<any> {
    return this.client.getOk(`/api/records/${recordId}`);
  }

  async status(recordId: number): Promise<string> {
    return (await this.get(recordId)).status;
  }

  async check(): Promise<string[]> {
    return ok(await this.client.post("/api/eligibility-checks")).map((record: any) => record.number);
  }

  /** Records whose retention period is over. */
  async eligible(count = 1): Promise<number[]> {
    const ids: number[] = [];
    for (let i = 0; i < count; i++) {
      ids.push(await this.record());
    }
    await this.check();
    return ids;
  }

  postHold(target: { recordId?: number; recordTypeId?: number }): Promise<ApiResponse> {
    return this.client.post("/api/holds", { ...target, reason: "Tax audit" });
  }

  async hold(target: { recordId?: number; recordTypeId?: number }): Promise<any> {
    return created(await this.postHold(target));
  }

  release(holdId: number): Promise<ApiResponse> {
    return this.client.post(`/api/holds/${holdId}/release`, { reason: "The audit is finished" });
  }

  postDisposal(...recordIds: number[]): Promise<ApiResponse> {
    return this.client.post("/api/disposals", { recordIds });
  }

  step(disposalId: number, step: "approve" | "reject" | "complete", body: Record<string, unknown> = {}): Promise<ApiResponse> {
    return this.client.as("user2").post(`/api/disposals/${disposalId}/${step}`, body);
  }

  async approved(...recordIds: number[]): Promise<number> {
    const { id } = created(await this.postDisposal(...recordIds));
    ok(await this.step(id, "approve"));
    return id;
  }

  async disposed(...recordIds: number[]): Promise<number> {
    const id = await this.approved(...recordIds);
    ok(await this.step(id, "complete", { method: "Shredded" }));
    return id;
  }
}
