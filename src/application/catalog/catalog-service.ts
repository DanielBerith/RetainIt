import { z } from "zod";
import { CatalogLimits, Department, newItem, type CatalogItem, type CatalogState } from "../../domain/catalog/catalog-item.js";
import { RecordType, RetentionTriggers } from "../../domain/catalog/record-type.js";
import { ConflictError } from "../common/errors.js";
import { mapPage, type Paged } from "../common/paging.js";
import { code, integer, object, oneOf, pagingShape, parse, query, text } from "../common/validation.js";
import { found, type AppUnitOfWork, type CatalogRepository, type Repositories, type Tx } from "../repositories.js";

const catalogQuery = z.object({ search: query.text(), isActive: query.boolean(), ...pagingShape });

const newCode = { code: code(CatalogLimits.code) };

const departmentDetails = { name: text(CatalogLimits.name) };

const typeDetails = {
  name: text(CatalogLimits.name),
  retentionMonths: integer(1, RecordType.MaxMonths),
  trigger: oneOf(RetentionTriggers),
};

interface Catalog<I extends CatalogItem<CatalogState>, D> {
  kind: string;
  items(repositories: Repositories): CatalogRepository<I>;
  requests: { create: z.ZodType<D & { code: string }>; update: z.ZodType<D> };
  create(code: string, details: D): I;
  update(item: I, details: D, tx: Tx): void;
}

export type CatalogDto<I extends CatalogItem<CatalogState>> = Omit<I["state"], "version">;

/** The departments or record types to choose from. */
export class CatalogService<I extends CatalogItem<CatalogState>, D> {
  readonly #uow: AppUnitOfWork;
  readonly #catalog: Catalog<I, D>;

  constructor(uow: AppUnitOfWork, catalog: Catalog<I, D>) {
    this.#uow = uow;
    this.#catalog = catalog;
  }

  list(input: unknown): Paged<CatalogDto<I>> {
    const filter = parse(catalogQuery, input);
    return this.#uow.read((tx) => mapPage(this.#catalog.items(tx).list(filter), catalogDto));
  }

  get(id: number): CatalogDto<I> {
    return this.#uow.read((tx) => catalogDto(found(this.#catalog.items(tx).get(id), this.#catalog.kind, id)));
  }

  create(actor: string, input: unknown): Promise<CatalogDto<I>> {
    const { kind, items, requests, create } = this.#catalog;
    const request = parse(requests.create, input);
    return this.#uow.write(actor, (tx) => {
      const item = create(request.code, request);
      if (items(tx).codeTaken(item.code)) {
        throw new ConflictError(`${kind} code ${item.code} is already in use.`);
      }
      items(tx).add(item);
      tx.save();
      return catalogDto(item);
    });
  }

  update(actor: string, id: number, input: unknown): Promise<CatalogDto<I>> {
    const request = parse(this.#catalog.requests.update, input);
    return this.#change(actor, id, (item, tx) => this.#catalog.update(item, request, tx));
  }

  setActive(actor: string, id: number, isActive: boolean): Promise<CatalogDto<I>> {
    return this.#change(actor, id, (item) => item.setActive(isActive));
  }

  #change(actor: string, id: number, change: (item: I, tx: Tx) => void): Promise<CatalogDto<I>> {
    return this.#uow.write(actor, (tx) => {
      const item = found(this.#catalog.items(tx).get(id), this.#catalog.kind, id);
      change(item, tx);
      return catalogDto(item);
    });
  }
}

function catalogDto<I extends CatalogItem<CatalogState>>(item: I): CatalogDto<I> {
  const { version: _version, ...state } = item.state;
  return { ...state, id: item.id } as CatalogDto<I>;
}

export function departmentService(uow: AppUnitOfWork) {
  return new CatalogService(uow, {
    kind: "Department",
    items: (tx) => tx.departments,
    requests: { create: object({ ...newCode, ...departmentDetails }), update: object(departmentDetails) },
    create: (code, { name }) => new Department(newItem(code, name)),
    update: (department, { name }) => department.rename(name),
  });
}

/** Another retention rule counts for the records that are already there too. */
export function recordTypeService(uow: AppUnitOfWork) {
  return new CatalogService(uow, {
    kind: "Record type",
    items: (tx) => tx.recordTypes,
    requests: { create: object({ ...newCode, ...typeDetails }), update: object(typeDetails) },
    create: (code, { name, ...rule }) => RecordType.create(code, name, rule),
    update: (type, { name, ...rule }, tx) => {
      type.rename(name);
      type.setRule(rule);
      tx.records.keptOfType(type.id).forEach((record) => record.applyRule(type, tx.now));
    },
  });
}
