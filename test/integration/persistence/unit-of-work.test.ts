import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConflictError } from "../../../src/application/common/errors.js";
import { found, type Repositories } from "../../../src/application/repositories.js";
import { Department, newItem } from "../../../src/domain/catalog/catalog-item.js";
import { RecordType } from "../../../src/domain/catalog/record-type.js";
import { LegalHold } from "../../../src/domain/holds/legal-hold.js";
import { EventDispatcher } from "../../../src/infrastructure/events/event-dispatcher.js";
import { applyMigrations, openDatabase, type AppDatabase } from "../../../src/infrastructure/persistence/database.js";
import { createRepositories } from "../../../src/infrastructure/persistence/repositories.js";
import { SqliteUnitOfWork } from "../../../src/infrastructure/persistence/unit-of-work.js";
import { ManualClock } from "../../../src/infrastructure/time/clocks.js";
import { EventRecorder } from "../support/client.js";
import { StartTime } from "../support/harness.js";

const department = (code: string) => new Department(newItem(code, "Finance"));

describe("the unit of work", () => {
  let database: AppDatabase;
  let uow: SqliteUnitOfWork<Repositories>;
  let recorder: EventRecorder;

  beforeEach(async () => {
    database = openDatabase(":memory:");
    applyMigrations(database);
    const events = new EventDispatcher();
    recorder = new EventRecorder();
    events.register("HoldApplied", recorder.handle);
    uow = new SqliteUnitOfWork<Repositories>(database, new ManualClock(StartTime), events, createRepositories);
    await uow.write("user1", (tx) => {
      tx.departments.add(department("FINANCE"));
      tx.recordTypes.add(RecordType.create("INVOICE", "Invoices", { retentionMonths: 24, trigger: "Created" }));
    });
  });

  afterEach(() => {
    database.close();
  });

  const audits = () => uow.read((tx) => tx.audit.list({}).totalCount);

  const holdOn = (recordTypeId: number) => LegalHold.place(1, { recordId: null, recordTypeId }, "Tax audit", "user3", StartTime);

  it("undoes everything and publishes nothing when the work fails", async () => {
    const work = uow.write("user1", (tx) => {
      tx.departments.add(department("LEGAL"));
      tx.holds.add(holdOn(1));
      tx.save();
      throw new Error("Stopped halfway.");
    });
    await expect(work).rejects.toThrow("Stopped halfway.");
    expect(uow.read((tx) => tx.departments.codeTaken("LEGAL"))).toBe(false);
    expect([audits(), recorder.events]).toEqual([2, []]);
  });

  it("refuses a record that points nowhere", async () => {
    await expect(uow.write("user1", (tx) => void tx.holds.add(holdOn(99)))).rejects.toThrow();
    expect([uow.read((tx) => tx.holds.count()), recorder.events]).toEqual([0, []]);
  });

  it("publishes events once the work is saved, with the new id", async () => {
    await uow.write("user1", (tx) => {
      tx.holds.add(holdOn(1));
      tx.save();
      expect(recorder.events).toEqual([]);
    });
    expect(recorder.received("HoldApplied")).toMatchObject([{ holdId: 1, holdNumber: "LH-000001" }]);
  });

  it("refuses to save over a newer version", async () => {
    const work = uow.write("user1", (tx) => {
      const loaded = found(tx.departments.get(1), "Department", 1);
      database.db.run(sql`update departments set version = version + 1 where id = 1`);
      loaded.rename("Accounts");
    });
    await expect(work).rejects.toThrow(ConflictError);
    expect(uow.read((tx) => tx.departments.get(1)?.state.name)).toBe("Finance");
  });

  it("reports a duplicate key as a conflict", async () => {
    const work = uow.write("user1", (tx) => void tx.departments.add(department("FINANCE")));
    await expect(work).rejects.toThrow("A record with the same key already exists.");
  });

  it("writes nothing for a record that did not change", async () => {
    await uow.write("user1", (tx) => found(tx.recordTypes.get(1), "Record type", 1).setRule({ retentionMonths: 24, trigger: "Created" }));
    expect([audits(), uow.read((tx) => tx.recordTypes.get(1)?.version)]).toEqual([2, 1]);
  });

  it("gives one instance per record in a transaction", () => {
    uow.read((tx) => expect(tx.departments.get(1)).toBe(tx.departments.all()[0]));
  });
});
