import { SystemActor } from "../application/common/ports.js";
import type { HoldApplied, HoldReleased } from "../domain/holds/legal-hold.js";
import type { RecordDisposed, RecordEligible } from "../domain/records/record.js";
import { DailyJob } from "../infrastructure/jobs/daily-job.js";
import { applyMigrations, openDatabase } from "../infrastructure/persistence/database.js";
import { seedSampleData } from "../infrastructure/seeding/sample-data.js";
import { SystemClock } from "../infrastructure/time/clocks.js";
import { buildApp } from "./app.js";
import { readBoolean, readInteger, readText, readTimeOfDay } from "./settings.js";

const env = process.env;
const port = readInteger(env, "PORT", 5098, 1, 65535);
const host = readText(env, "HOST", "127.0.0.1");
const databasePath = readText(env, "DATABASE_PATH", "retainit.db");
const seed = readBoolean(env, "SEED_SAMPLE_DATA", true);
const jobEnabled = readBoolean(env, "DAILY_JOB_ENABLED", true);
const minuteOfDay = readTimeOfDay(env, "DAILY_JOB_TIME", "03:00");
const level = readText(env, "LOG_LEVEL", "info");

const database = openDatabase(databasePath);
applyMigrations(database);
const clock = new SystemClock();
const { server, services, events, servicesAt } = buildApp({ database, clock, logger: { level } });

if (seed) {
  const seeded = await seedSampleData(servicesAt, clock);
  server.log.info(seeded ? "Sample data added." : "Sample data already present.");
}

events.register<RecordEligible>("RecordEligible", (e) => server.log.info(`Record ${e.recordNumber} can be disposed of.`));
events.register<RecordDisposed>("RecordDisposed", (e) =>
  server.log.info(`Record ${e.recordNumber} was disposed of, see ${e.certificateNumber}.`),
);
events.register<HoldApplied>("HoldApplied", (e) => server.log.info(`Hold ${e.holdNumber} was applied: ${e.reason}`));
events.register<HoldReleased>("HoldReleased", (e) => server.log.info(`Hold ${e.holdNumber} was released: ${e.reason}`));

if (jobEnabled) {
  const job = new DailyJob({
    name: "Retention check",
    clock,
    minuteOfDay,
    work: async () => {
      const eligible = await services.records.markEligible(SystemActor);
      return `${eligible.length} more records can be disposed of`;
    },
    logger: { info: (message) => server.log.info(message), error: (message, error) => server.log.error({ err: error }, message) },
  });
  job.start();
  server.addHook("onClose", async () => job.stop());
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}

await server.listen({ port, host });
