import type { DateOnly } from "../common/dates.js";
import { monthOf, nextMonth, shiftMonth, type Month } from "../common/months.js";
import type { RecordStatus } from "./record.js";

/** How many records have something in common. */
export interface RecordGroup {
  departmentId: number;
  recordTypeId: number;
  status: RecordStatus;
  isHeld: boolean;
  records: number;
}

export interface RetentionFigures {
  id: number;
  records: number;
  active: number;
  eligible: number;
  disposed: number;
  underHold: number;
}

/** Counts per department or record type. Records under hold are counted as active too. */
export function figuresPer(key: "departmentId" | "recordTypeId", groups: readonly RecordGroup[]): RetentionFigures[] {
  const figures = new Map<number, RetentionFigures>();
  for (const { [key]: id, status, isHeld, records } of groups) {
    const line = figures.get(id) ?? { id, records: 0, active: 0, eligible: 0, disposed: 0, underHold: 0 };
    line.records += records;
    line.active += status === "Active" ? records : 0;
    line.eligible += status === "Eligible" ? records : 0;
    line.disposed += status === "Disposed" ? records : 0;
    line.underHold += isHeld ? records : 0;
    figures.set(id, line);
  }
  return [...figures.values()].toSorted((a, b) => a.id - b.id);
}

export interface DisposalForecast {
  /** Records whose date passed before this month. */
  overdue: number;
  months: { month: Month; records: number }[];
  /** Records that go later. */
  later: number;
  /** Records whose retention period hasn't started. */
  withoutDate: number;
}

/** When the records that are still kept can go. */
export function disposalForecast(
  dates: readonly { disposalDate: DateOnly | null; records: number }[],
  today: DateOnly,
  months: number,
): DisposalForecast {
  const first = monthOf(today);
  const end = shiftMonth(first, months);
  const forecast: DisposalForecast = { overdue: 0, months: [], later: 0, withoutDate: 0 };
  const perMonth = new Map<Month, number>();
  for (let month = first; month < end; month = nextMonth(month)) {
    perMonth.set(month, 0);
  }
  for (const { disposalDate, records } of dates) {
    const month = disposalDate === null ? null : monthOf(disposalDate);
    if (month === null) {
      forecast.withoutDate += records;
    } else if (month < first) {
      forecast.overdue += records;
    } else if (month >= end) {
      forecast.later += records;
    } else {
      perMonth.set(month, (perMonth.get(month) ?? 0) + records);
    }
  }
  return { ...forecast, months: [...perMonth].map(([month, records]) => ({ month, records })) };
}
