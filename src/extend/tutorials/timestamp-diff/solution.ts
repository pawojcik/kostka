// timestamp_diff(unit, start, end): the number of whole units from start to end,
// rounded toward zero. The reference solution, as it is after step 3.
import type { Kostka } from "kostka";

export default function install(kostka: Kostka): void {
  const { SECOND_US, MINUTE_US, HOUR_US, DAY_US } = kostka.time;
  // a Map, not an object: an object would also answer to 'constructor'
  const FIXED_US = new Map([
    ["microsecond", 1], ["millisecond", 1000], ["second", SECOND_US], ["minute", MINUTE_US],
    ["hour", HOUR_US], ["day", DAY_US], ["week", 7 * DAY_US],
  ]);
  const CALENDAR_MONTHS = new Map([["month", 1], ["quarter", 3], ["year", 12]]);
  const UNITS = [...FIXED_US.keys(), ...CALENDAR_MONTHS.keys()];

  function timestampDiff(unit: string, start: number, end: number): number {
    const name = unit.toLowerCase();
    const us = FIXED_US.get(name);
    if (us !== undefined) return Math.trunc((end - start) / us);
    const months = CALENDAR_MONTHS.get(name);
    if (months !== undefined) return Math.trunc(monthsBetween(start, end) / months);
    throw new kostka.errors.ExecutionError(`timestamp_diff(): unknown unit '${unit}'; expected one of ${UNITS.join(", ")}`);
  }

  kostka.functions.register({
    name: "timestamp_diff",
    category: "date",
    doc: "whole units (microsecond to week, month, quarter, year) from start to end, rounded toward zero",
    signature: "timestamp_diff(unit string, start timestamp, end timestamp) → int",
    resolve: kostka.functions.overloads([
      { args: ["string", "timestamp", "timestamp"], returns: "int", impl: (unit, start, end) => timestampDiff(unit as string, start as number, end as number) },
    ], "timestamp_diff"),
  });
}

/** Whole months from start to end (microseconds since 1970-01-01), rounded toward
 * zero: a month is complete once end reaches start's day of the month and time of
 * day. */
function monthsBetween(start: number, end: number): number {
  const s = new Date(Math.floor(start / 1000)), e = new Date(Math.floor(end / 1000));
  let months = (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + (e.getUTCMonth() - s.getUTCMonth());
  // how far into its month each one is: its day of the month and time of day
  const startInMonth = start - Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1) * 1000;
  const endInMonth = end - Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), 1) * 1000;
  if (end >= start && endInMonth < startInMonth) months--;
  if (end < start && endInMonth > startInMonth) months++;
  return months;
}
