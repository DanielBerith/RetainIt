# RetainIt

Records retention and legal hold. It knows how long every record has to be kept, stops the disposal of anything under a legal
hold, and proves what was destroyed. Records are metadata only: the files or boxes themselves are kept elsewhere.

Backend only: a TypeScript HTTP API on Node.js with Fastify, Drizzle ORM and SQLite
(better-sqlite3), split into domain, application, infrastructure and api layers, with Vitest
unit and integration tests.

## From record to certificate

A record type sets how many months its records are kept, counted from their creation or from a closing event such as the end
of a contract. That gives every record its disposal date.

| Status | What it means |
| --- | --- |
| `Active` | The record has to stay, because its disposal date is still to come or it is under hold |
| `Eligible` | The daily check found that its disposal date has passed |
| `Disposed` | It was destroyed. Its certificate entry has the details of that moment |

Eligible records are destroyed in four steps: somebody requests a disposal, somebody else approves it, the records are
destroyed, and completing the disposal writes a certificate entry for each of them.

A hold is on one record or on a whole record type, including records that are added later. A record under hold is no longer
eligible. Holds are checked again when a disposal is approved and when it is completed, so a late hold stops it too.

## What is built

- **Record types** with a retention period and its trigger. A new rule gives the records that are already there another
  disposal date.
- **Records** with an owning department, registered one by one or in a batch. Changing the type can't take a record out of a
  hold.
- **Legal holds** with a reason, and their release. After the last release the daily check marks the record again.
- **Disposals** with the statuses `Requested`, `Approved`, `Rejected` and `Completed`. Any other change of status is rejected
  with `409 Conflict`. A record under hold can be left out so the others can go.
- **Certificates** for everything that was destroyed, with who approved it and how it was done.
- **Daily job** that marks records eligible for disposal, at start-up and then at a set time.
- **Reports**: due for disposal, under hold, counts per department and record type, and a forecast per month. Records and
  certificates can be exported as CSV.
- **Concurrency**: every write runs in one SQLite transaction that takes the write lock before it reads, so a record can't be
  destroyed while a hold is being applied. Saving a stale copy returns `409 Conflict`.
- **Audit trail**: every insert, update and delete is written to an audit table in the same transaction, with the
  changed values, the time and the actor from the `X-Actor` header. Entity types are the class names, such as
  `Record`, `LegalHold`, `Disposal`, `DisposalItem`, `CertificateEntry`, `Department` and `RecordType`.
- **Domain events**, published after the transaction commits to any handler registered on the event dispatcher:
  - `RecordEligible`, with the disposal date;
  - `HoldApplied` and `HoldReleased`, with the reason;
  - `RecordDisposed`, with the number of its certificate entry.

  The server only logs them; they are the hook for the features below.
- **Lists**: every list endpoint supports filters plus `page` and `pageSize` (max 100).
- **Seed data**: a year of retention in four departments: records, holds and disposals in every status, a hold on a record and one on a record
type, and a contract that is still running.

## Not built yet

These are deliberately left for later. The domain events above and the design leave room for them:

- File storage integration
- Content classification
- Access requests
- Archive transfer
- Rule sets per country

Authentication is also outside the current scope: the `X-Actor` header only labels audit entries and records.

## Requirements

- Node.js 22 or later, with npm

## Build, run and test

From the repository root:

```bash
npm install
npm run build
npm test
npm start
```

`npm test` runs the unit and integration tests; `npm run test:unit` and `npm run test:integration` run one
group, and `npm run typecheck` checks the types of the source and the tests. `npm run dev` starts the API
from the TypeScript sources without a build.

The API listens on `http://localhost:5098`. On start-up it applies the migrations in `drizzle/` to a SQLite
file named `retainit.db` in the current folder, then loads the seed data if the database is empty. Delete
the file to start over.

Settings are read from environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `5098` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to listen on |
| `DATABASE_PATH` | `retainit.db` | SQLite database file |
| `SEED_SAMPLE_DATA` | `true` | Load sample data into an empty database |
| `DAILY_JOB_ENABLED` | `true` | Mark eligible records every day |
| `DAILY_JOB_TIME` | `03:00` | When to mark them, in UTC |
| `LOG_LEVEL` | `info` | Log level (`fatal`, `error`, `warn`, `info`, `debug`) |

To add a migration after changing `src/infrastructure/persistence/schema.ts`:

```bash
npm run db:generate
```

## Example requests

The ids refer to the seed data in a new database: record 2 is eligible, disposal 4 waits for approval, and hold 2 keeps all
contracts.

```bash
# What can go, and what can't
curl "http://localhost:5098/api/reports/due-for-disposal?by=2030-12-31"
curl http://localhost:5098/api/reports/under-hold
curl http://localhost:5098/api/reports/forecast

# Register a record that is kept for five years after the contract ends
curl -X POST http://localhost:5098/api/records -H "X-Actor: user1" -H "Content-Type: application/json" \
     -d '{"title":"Contract with Supplier D","departmentId":2,"recordTypeId":2,"createdOn":"2024-05-01"}'
curl -X POST http://localhost:5098/api/records/13/close -H "X-Actor: user1" -H "Content-Type: application/json" \
     -d '{"event":"Contract ended","closedOn":"2025-04-30"}'

# Put a record under hold and release it again
curl -X POST http://localhost:5098/api/holds -H "X-Actor: user3" -H "Content-Type: application/json" -d '{"recordId":2,"reason":"Tax audit"}'
curl -X POST http://localhost:5098/api/holds/4/release -H "X-Actor: user3" -H "Content-Type: application/json" -d '{"reason":"Audit finished"}'
curl -X POST http://localhost:5098/api/eligibility-checks

# Dispose of the applications that were requested
curl -X POST http://localhost:5098/api/disposals/4/approve -H "X-Actor: user2"
curl -X POST http://localhost:5098/api/disposals/4/complete -H "X-Actor: user1" -H "Content-Type: application/json" -d '{"method":"Shredded"}'
curl http://localhost:5098/api/certificates

# What happened to the record
curl http://localhost:5098/api/records/12/history
curl "http://localhost:5098/api/audit?entityType=Record&entityId=12"
```

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/records` | List (`search`, `departmentId`, `recordTypeId`, `status`, `isClosed`, `isHeld`, `dueBy`, paging) |
| GET | `/api/records/export` | The same list as CSV |
| GET | `/api/records/{id}` | One record with its holds |
| GET | `/api/records/{id}/history` | Everything that happened to it |
| POST | `/api/records` | Register (`title`, `departmentId`, `recordTypeId`, `createdOn`, optional `location`) |
| POST | `/api/record-batches` | Register several at once (`records`) |
| PUT | `/api/records/{id}` | Change the details |
| POST | `/api/records/{id}/close` | Record the closing event (`event`, optional `closedOn`) |
| POST | `/api/records/{id}/reopen` | Take the closing event back |
| POST | `/api/eligibility-checks` | Run the daily check now |
| GET | `/api/holds` | List (`search`, `status`, `recordId`, `recordTypeId`, paging) |
| GET | `/api/holds/{id}` | One hold |
| POST | `/api/holds` | Apply (`recordId` or `recordTypeId`, `reason`) |
| POST | `/api/holds/{id}/release` | Release (`reason`) |
| GET | `/api/disposals` | List (`status`, `recordId`, `from`, `to`, paging) |
| GET | `/api/disposals/{id}` | One disposal with its records |
| POST | `/api/disposals` | Request (`recordIds`, optional `comment`) |
| POST | `/api/disposals/{id}/approve` | Approve, by somebody else |
| POST | `/api/disposals/{id}/reject` | Reject (`reason`) |
| POST | `/api/disposals/{id}/complete` | Record that it was done (`method`) |
| DELETE | `/api/disposals/{id}/records/{recordId}` | Leave a record out |
| GET | `/api/certificates` | List (`search`, `department`, `recordType`, `from`, `to`, paging) |
| GET | `/api/certificates/export` | The same list as CSV |
| GET | `/api/reports/due-for-disposal` | Records that can go (`by`, `departmentId`, `recordTypeId`, paging) |
| GET | `/api/reports/under-hold` | Records that can't (`departmentId`, `recordTypeId`, paging) |
| GET | `/api/reports/overview` | Counts per department and record type |
| GET | `/api/reports/forecast` | Records that can go per month (`months`) |
| GET | `/api/departments`, `/record-types` | List (`search`, `isActive`, paging) |
| GET | `/api/departments/{id}`, `/record-types/{id}` | One of them |
| POST | `/api/departments`, `/record-types` | Create (`code`, `name`, for a record type `retentionMonths` and `trigger`) |
| PUT | `/api/departments/{id}`, `/record-types/{id}` | Change everything but the code |
| POST | `/api/departments/{id}/activate`, `/deactivate` | Change the active flag, also for record types |
| GET | `/api/audit` | Audit entries (`entityType`, `entityId`, `action`, `actor`, `from`, `to`, paging) |

Errors use problem details:

- `400` for invalid input, with field errors, and for unreadable bodies or query values.
- `404` for unknown records.
- `409` for invalid status changes, with a `code`, and for duplicates and stale updates.
- `422` for broken business rules, with a `code` such as `record_on_hold`, `record_not_eligible`
  or `own_request`.

## Project layout

```
src/
  domain/          Retention rules, records, holds, disposals, figures
  application/     Use cases, request validation, paging, DTOs, repository ports
  infrastructure/  Drizzle schema and repositories, change tracking with audit, events, daily job, seed data
  api/             Fastify routes, error mapping, settings, server start-up
drizzle/           Generated SQL migrations
test/
  unit/            Domain and validation rules, no database
  integration/     The HTTP API against an in-memory SQLite database, including concurrent requests
```

The calculations live in plain functions and classes without database access. Routes only read the request
and call an application service. Times come from a `Clock`, so tests use a manual clock.

## License

Released under the MIT License. See [LICENSE](LICENSE).
