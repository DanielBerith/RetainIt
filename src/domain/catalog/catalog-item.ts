import { switchActive } from "../common/active.js";
import { AggregateRoot } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Guard } from "../common/guard.js";

export interface CatalogState {
  id: number;
  version: number;
  code: string;
  name: string;
  isActive: boolean;
}

export const CatalogLimits = { code: 20, name: 100 };

/** Something to choose from, with a code of its own. */
export abstract class CatalogItem<S extends CatalogState = CatalogState> extends AggregateRoot {
  abstract readonly kind: string;
  readonly state: Readonly<S>;
  readonly #state: S;

  constructor(state: S) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
  }

  get code(): string {
    return this.#state.code;
  }

  rename(name: string): void {
    this.change({ name: Guard.text(name, "Name", CatalogLimits.name) });
  }

  setActive(isActive: boolean): void {
    this.change({ isActive: switchActive(this.#state.isActive, isActive, this.kind, this.code) });
  }

  ensureActive(): void {
    if (!this.#state.isActive) {
      throw new BusinessRuleError(`${this.kind.toLowerCase().replaceAll(" ", "_")}_inactive`, `${this.kind} ${this.code} is inactive.`);
    }
  }

  protected change(values: Partial<S> | Partial<CatalogState>): void {
    Object.assign(this.#state, values);
  }
}

export class Department extends CatalogItem {
  readonly kind = "Department";
}

export function newItem(code: string, name: string): CatalogState {
  return {
    id: 0,
    version: 0,
    code: Guard.code(code, "Code", CatalogLimits.code),
    name: Guard.text(name, "Name", CatalogLimits.name),
    isActive: true,
  };
}
