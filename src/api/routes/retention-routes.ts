import type { FastifyInstance, FastifyReply } from "fastify";
import type { CatalogService } from "../../application/catalog/catalog-service.js";
import type { Services } from "../../application/services.js";
import type { CatalogItem, CatalogState } from "../../domain/catalog/catalog-item.js";
import { actorOf, created, idParam } from "../http.js";

const csv = (reply: FastifyReply, name: string, text: string) =>
  reply.type("text/csv").header("content-disposition", `attachment; filename="${name}.csv"`).send(text);

export function catalogRoutes<I extends CatalogItem<CatalogState>, D>(
  app: FastifyInstance,
  base: string,
  items: CatalogService<I, D>,
): void {
  const one = `${base}/:id`;
  app.get(base, async (request) => items.list(request.query));
  app.get(one, async (request) => items.get(idParam(request)));
  app.post(base, async (request, reply) => created(reply, base, await items.create(actorOf(request), request.body)));
  app.put(one, async (request) => items.update(actorOf(request), idParam(request), request.body));
  app.post(`${one}/activate`, async (request) => items.setActive(actorOf(request), idParam(request), true));
  app.post(`${one}/deactivate`, async (request) => items.setActive(actorOf(request), idParam(request), false));
}

export function recordRoutes(app: FastifyInstance, { records }: Services): void {
  const base = "/api/records";
  const one = `${base}/:id`;
  app.get(base, async (request) => records.list(request.query));
  app.get(one, async (request) => records.get(idParam(request)));
  app.get(`${one}/history`, async (request) => records.history(idParam(request)));
  app.get(`${base}/export`, async (request, reply) => csv(reply, "records", records.export(request.query)));
  app.post(base, async (request, reply) => created(reply, base, await records.register(actorOf(request), request.body)));
  app.post("/api/record-batches", async (request, reply) =>
    reply.code(201).send(await records.registerBatch(actorOf(request), request.body)),
  );
  app.put(one, async (request) => records.update(actorOf(request), idParam(request), request.body));
  app.post(`${one}/close`, async (request) => records.close(actorOf(request), idParam(request), request.body));
  app.post(`${one}/reopen`, async (request) => records.reopen(actorOf(request), idParam(request)));
  app.post("/api/eligibility-checks", async (request) => records.markEligible(actorOf(request)));
}

export function holdRoutes(app: FastifyInstance, { holds }: Services): void {
  const base = "/api/holds";
  const one = `${base}/:id`;
  app.get(base, async (request) => holds.list(request.query));
  app.get(one, async (request) => holds.get(idParam(request)));
  app.post(base, async (request, reply) => created(reply, base, await holds.apply(actorOf(request), request.body)));
  app.post(`${one}/release`, async (request) => holds.release(actorOf(request), idParam(request), request.body));
}

export function disposalRoutes(app: FastifyInstance, { disposals }: Services): void {
  const base = "/api/disposals";
  const one = `${base}/:id`;
  app.get(base, async (request) => disposals.list(request.query));
  app.get(one, async (request) => disposals.get(idParam(request)));
  app.post(base, async (request, reply) => created(reply, base, await disposals.request(actorOf(request), request.body)));
  app.post(`${one}/approve`, async (request) => disposals.approve(actorOf(request), idParam(request)));
  app.post(`${one}/reject`, async (request) => disposals.reject(actorOf(request), idParam(request), request.body));
  app.post(`${one}/complete`, async (request) => disposals.complete(actorOf(request), idParam(request), request.body));
  app.delete(`${one}/records/:recordId`, async (request) =>
    disposals.removeRecord(actorOf(request), idParam(request), idParam(request, "recordId")),
  );
  app.get("/api/certificates", async (request) => disposals.certificates(request.query));
  app.get("/api/certificates/export", async (request, reply) => csv(reply, "certificates", disposals.exportCertificates(request.query)));
}

export function reportRoutes(app: FastifyInstance, { reports }: Services): void {
  app.get("/api/reports/due-for-disposal", async (request) => reports.dueForDisposal(request.query));
  app.get("/api/reports/under-hold", async (request) => reports.underHold(request.query));
  app.get("/api/reports/overview", async () => reports.overview());
  app.get("/api/reports/forecast", async (request) => reports.forecast(request.query));
}
