// "Add a function: timestamp_diff", in three steps: fixed units, calendar units, then
// nulls, dates, errors and a query. The reader's code starts as starter.ts; step 2
// adds a stub of monthsBetween at its marker. The checks are in checks.ts, and the
// reference solution after each step in solution-1.ts, solution-2.ts and solution.ts.

import { stepMarker, type Tutorial } from "../../tutorial.ts";
import { SIGNATURE, STEP_1_CHECKS, STEP_2_CHECKS, STEP_3_CHECKS, TABLES, UNITS } from "./checks.ts";

export const TIMESTAMP_DIFF: Tutorial = {
  id: "timestamp-diff",
  title: "Add a function: timestamp_diff",
  summary: "Write timestamp_diff(unit, start, end), the whole units between two timestamps, and use it in queries on both engines.",
  starter: "starter.ts",
  tables: TABLES,
  steps: [
    {
      title: "Register the function (fixed units)",
      instructions: `Register ${SIGNATURE}. It gives the number of whole units from start to end, rounded toward zero: 90 minutes is 1 hour, and -90 minutes is -1 hour.

A timestamp reaches your function as a number: whole microseconds since 1970-01-01. So for a unit of fixed length, divide the difference by the microseconds in the unit, and round toward zero with Math.trunc. kostka.time has the microseconds in a second, a minute, an hour and a day.

The units of this step: ${UNITS.slice(0, 7).join(", ")}.

Build resolve with kostka.functions.overloads: one overload, args ["string", "timestamp", "timestamp"], returns "int", and an impl. Give the function the signature above.`,
      api: ["functions.register", "functions.overloads", "time.SECOND_US", "time.MINUTE_US", "time.HOUR_US", "time.DAY_US"],
      starter: null,
      solution: "solution-1.ts",
      checks: STEP_1_CHECKS,
      example: `select timestamp_diff('minute', pickup_time, dropoff_time) minutes, count(*) trips
from trips
group by timestamp_diff('minute', pickup_time, dropoff_time)
order by minutes
limit 20`,
    },
    {
      title: "Calendar units",
      instructions: `Add month, quarter and year. A month has no fixed length, so count calendar months instead.

Let m be (end's year - start's year) × 12 + (end's month - start's month). A month is complete only once end reaches start's day of the month and time of day: if end is after start but its day and time come before start's, take one off; if end is before start and its day and time come after start's, add one. So 2024-01-31 to 2024-02-29 is 0 months.

A quarter is m / 3 and a year m / 12, rounded toward zero.

Your code now has a stub of monthsBetween (where it said ${stepMarker(2)}): write it, and call it for the calendar units.`,
      api: ["functions.register"],
      starter: `/** Whole months from start to end (microseconds since 1970-01-01), rounded toward
 * zero: a month is complete once end reaches start's day of the month and time of
 * day. */
function monthsBetween(start: number, end: number): number {
  // TODO: count the months (new Date(start / 1000) gives a Date to read them from)
  return 0;
}`,
      solution: "solution-2.ts",
      checks: STEP_2_CHECKS,
      example: `select timestamp_diff('month', pickup_time, timestamp '2024-12-25 00:00:00') months_to_christmas, count(*) trips
from trips
group by timestamp_diff('month', pickup_time, timestamp '2024-12-25 00:00:00')
order by months_to_christmas`,
    },
    {
      title: "Nulls, dates, errors, and a query",
      instructions: `Make timestamp_diff behave like a built-in function.

- A null argument gives null. An overload with impl already does this: impl never sees a null.
- A date argument counts from its midnight. kostka widens a date to a timestamp for you, since the overload asks for timestamps.
- The unit ignores case: 'Hour' is 'hour'.
- An unknown unit is an error, not null: throw a kostka.errors.ExecutionError that lists the units, as date_trunc does.

The last check runs a query over a table of trips, grouped by the hours each one took, on kostka and on the Spark-style engine.`,
      api: ["functions.overloads", "functions.strict", "errors.ExecutionError"],
      starter: null,
      solution: "solution.ts",
      checks: STEP_3_CHECKS,
      example: `select timestamp_diff('Hour', pickup_time, dropoff_time) hours, count(*) trips, round(avg(distance), 2) avg_miles
from trips
group by timestamp_diff('Hour', pickup_time, dropoff_time)
order by hours`,
    },
  ],
};
