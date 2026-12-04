// timestamp_diff(unit, start, end): the number of whole units from start to end,
// rounded toward zero. The reference solution, as it is after step 1.
import type { Kostka } from "kostka";

export default function install(kostka: Kostka): void {
  const { SECOND_US, MINUTE_US, HOUR_US, DAY_US } = kostka.time;
  // a Map, not an object: an object would also answer to 'constructor'
  const FIXED_US = new Map([
    ["microsecond", 1], ["millisecond", 1000], ["second", SECOND_US], ["minute", MINUTE_US],
    ["hour", HOUR_US], ["day", DAY_US], ["week", 7 * DAY_US],
  ]);

  function timestampDiff(unit: string, start: number, end: number): number | null {
    const us = FIXED_US.get(unit);
    if (us !== undefined) return Math.trunc((end - start) / us);
    return null;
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

// @step 2
