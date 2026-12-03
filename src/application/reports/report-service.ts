import { z } from "zod";
import type { CatalogItem, CatalogState } from "../../domain/catalog/catalog-item.js";
import { dateOf, daysBetween } from "../../domain/common/dates.js";
import { disposalForecast, figuresPer, type DisposalForecast, type RetentionFigures } from "../../domain/records/retention-figures.js";
import { mapPage, type Paged } from "../common/paging.js";
import { pagingShape, parse, query } from "../common/validation.js";
import { recordDto, type RecordDto } from "../records/record-service.js";
import type { AppUnitOfWork } from "../repositories.js";

const scope = { departmentId: query.id(), recordTypeId: query.id(), ...pagingShape };

const dueQuery = z.object({ by: query.date(), ...scope });

const heldQuery = z.object(scope);

const forecastQuery = z.object({ months: query.integer(1, 60) });

type DueRecordDto = RecordDto & { daysOverdue: number };

type Named<T> = T & { code: string; name: string };

export interface OverviewDto {
  departments: Named<RetentionFigures>[];
  recordTypes: Named<RetentionFigures>[];
}

export class ReportService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  /** Records that can go by a date, today by default. */
  dueForDisposal(input: unknown): Paged<DueRecordDto> {
    const { by, ...filter } = parse(dueQuery, input);
    return this.#uow.read((tx) => {
      const today = dateOf(tx.now);
      const toDto = recordDto(tx);
      return mapPage(tx.records.list({ ...filter, dueBy: by ?? today, isHeld: false }), (record) => ({
        ...toDto(record),
        daysOverdue: Math.max(0, daysBetween(record.state.disposalDate ?? today, today)),
      }));
    });
  }

  /** Records under hold, with the holds that keep them. */
  underHold(input: unknown): Paged<RecordDto> {
    const filter = parse(heldQuery, input);
    return this.#uow.read((tx) => mapPage(tx.records.list({ ...filter, isHeld: true }), recordDto(tx)));
  }

  overview(): OverviewDto {
    return this.#uow.read((tx) => {
      const groups = tx.records.groups();
      return {
        departments: named(figuresPer("departmentId", groups), tx.departments.all()),
        recordTypes: named(figuresPer("recordTypeId", groups), tx.recordTypes.all()),
      };
    });
  }

  /** How many records can go in the coming months, a year by default. */
  forecast(input: unknown): DisposalForecast {
    const { months = 12 } = parse(forecastQuery, input);
    return this.#uow.read((tx) => disposalForecast(tx.records.disposalDates(), dateOf(tx.now), months));
  }
}

function named<T extends { id: number }>(lines: readonly T[], items: readonly CatalogItem<CatalogState>[]): Named<T>[] {
  const byId = new Map(items.map((item) => [item.id, item.state]));
  return lines.map((line) => ({ ...line, code: byId.get(line.id)?.code ?? "", name: byId.get(line.id)?.name ?? "" }));
}
