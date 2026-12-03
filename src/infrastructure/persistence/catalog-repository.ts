import { asc, eq, or } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { paged, pageWindow, type Paged } from "../../application/common/paging.js";
import type { CatalogFilter, CatalogRepository } from "../../application/repositories.js";
import type { CatalogItem, CatalogState } from "../../domain/catalog/catalog-item.js";
import type { AggregateMapping, VersionedTable } from "./change-tracker.js";
import { allOf, contains, countRows, Repository } from "./repository.js";
import type { RepositoryContext } from "./unit-of-work.js";

type CatalogTable = VersionedTable & { code: SQLiteColumn; name: SQLiteColumn; isActive: SQLiteColumn };

export class SqliteCatalogRepository<I extends CatalogItem<CatalogState>, S extends CatalogState>
  extends Repository<I>
  implements CatalogRepository<I>
{
  protected readonly mapping: AggregateMapping<I>;
  readonly #table: CatalogTable;
  readonly #create: new (state: S) => I;

  constructor(context: RepositoryContext, mapping: AggregateMapping<I>, table: CatalogTable, create: new (state: S) => I) {
    super(context);
    this.mapping = mapping;
    this.#table = table;
    this.#create = create;
  }

  get(id: number): I | undefined {
    return this.#restore(this.db.select().from(this.#table).where(eq(this.#table.id, id)).all())[0];
  }

  all(): I[] {
    return this.#restore(this.db.select().from(this.#table).orderBy(asc(this.#table.code)).all());
  }

  codeTaken(code: string): boolean {
    return countRows(this.db, this.#table, eq(this.#table.code, code)) > 0;
  }

  list(filter: CatalogFilter): Paged<I> {
    const t = this.#table;
    const condition = allOf([
      filter.search ? or(contains(t.code, filter.search), contains(t.name, filter.search)) : undefined,
      filter.isActive === undefined ? undefined : eq(t.isActive, filter.isActive),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(t).where(condition).orderBy(asc(t.code)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, t, condition));
  }

  #restore(rows: readonly Record<string, unknown>[]): I[] {
    return (rows as unknown as S[]).map((row) => this.loaded(row.id, () => new this.#create(row)));
  }
}
