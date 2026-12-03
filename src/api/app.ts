import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import type { Clock } from "../application/common/ports.js";
import type { Repositories } from "../application/repositories.js";
import { createServices, type Services } from "../application/services.js";
import { EventDispatcher } from "../infrastructure/events/event-dispatcher.js";
import type { AppDatabase } from "../infrastructure/persistence/database.js";
import { createRepositories } from "../infrastructure/persistence/repositories.js";
import { SqliteUnitOfWork } from "../infrastructure/persistence/unit-of-work.js";
import { registerJsonBodies } from "./http.js";
import { registerProblemHandling } from "./problems.js";
import { auditRoutes } from "./routes/audit-routes.js";
import { catalogRoutes, disposalRoutes, holdRoutes, recordRoutes, reportRoutes } from "./routes/retention-routes.js";

export interface AppOptions {
  database: AppDatabase;
  clock: Clock;
  logger?: FastifyServerOptions["logger"];
}

export interface App {
  server: FastifyInstance;
  services: Services;
  events: EventDispatcher;
  /** Services that read the time from another clock, used to replay the sample history. */
  servicesAt(clock: Clock): Services;
}

export function buildApp(options: AppOptions): App {
  const server = Fastify({ logger: options.logger ?? false });
  const events = new EventDispatcher((message, error) => server.log.error({ err: error }, message));
  const servicesAt = (clock: Clock) =>
    createServices(new SqliteUnitOfWork<Repositories>(options.database, clock, events, createRepositories));
  const services = servicesAt(options.clock);

  registerJsonBodies(server);
  registerProblemHandling(server);
  catalogRoutes(server, "/api/departments", services.departments);
  catalogRoutes(server, "/api/record-types", services.recordTypes);
  recordRoutes(server, services);
  holdRoutes(server, services);
  disposalRoutes(server, services);
  reportRoutes(server, services);
  auditRoutes(server, services.audit);
  server.addHook("onClose", async () => options.database.close());
  return { server, services, events, servicesAt };
}
