// pruning_ranges: a rule that adds, next to a filter the statistics can't use, a range
// on the column that they can, so that file pruning skips files. Your extension:
// kostka runs its install(kostka) when it is loaded.
import type { ColumnRef, Expr, Kostka, Value } from "kostka";

export default function install(kostka: Kostka): void {
  // TODO: register the rule pruning_ranges with kostka.rules.register, to run just
  // before file_pruning. For a Filter directly above a Scan, it adds a range on c
  // next to each date_trunc(unit, c) = literal and to_date(c) = literal.

  // @step 2
}

/** The units date_trunc takes. On a date, the units below a day leave it as it is. */
const UNITS = ["year", "quarter", "month", "week", "day", "hour", "minute", "second"];
const TIME_UNITS = ["hour", "minute", "second"];

const SECOND_US = 1_000_000;
const DAY_US = 86_400 * SECOND_US;
/** The units of a fixed length, in microseconds. */
const STEP_US = new Map([["second", SECOND_US], ["minute", 60 * SECOND_US], ["hour", 3600 * SECOND_US], ["day", DAY_US]]);
const MONTHS = new Map([["month", 1], ["quarter", 3], ["year", 12]]);

/** The start of the unit (as date_trunc has them: weeks start on Monday) that holds
 * the timestamp `us`, and the start of the next one, in microseconds. */
function unitAround(us: number, unit: string): [number, number] {
  const step = STEP_US.get(unit);
  if (step !== undefined) {
    const start = Math.floor(us / step) * step;
    return [start, start + step];
  }
  const days = Math.floor(us / DAY_US);
  const day = new Date(days * (DAY_US / 1000));
  if (unit === "week") {
    const monday = days - ((day.getUTCDay() + 6) % 7);
    return [monday * DAY_US, (monday + 7) * DAY_US];
  }
  const months = MONTHS.get(unit) ?? 1;
  const year = day.getUTCFullYear(), month = day.getUTCMonth() - (day.getUTCMonth() % months);
  return [Date.UTC(year, month, 1) * 1000, Date.UTC(year, month + months, 1) * 1000];
}
