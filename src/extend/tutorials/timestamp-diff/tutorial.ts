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
  exampleTables: [],
  steps: [
    {
      title: "Register the function (fixed units)",
      instructions: `## Your extension

Your code is a module whose default export is a function \`install(kostka)\`. kostka calls it once, when your code is loaded, and gives it the \`kostka\` object: everything your code adds to the engine goes through that object. Register every function while \`install\` runs. When your code is loaded again, what the old code registered is removed first.

The types in your code are removed before it runs, not checked: \`import type { Kostka } from "kostka"\` is there for you to read.

## Register a function

\`kostka.functions.register(fn)\` adds a function that SQL can call. \`fn\` is an object with:

- \`name\`: the name in SQL: lower case letters, digits and _. It must not be the name of a function that exists already.
- \`category\`: where the reference lists it: "arithmetic", "comparison", "logic", "string", "date", "math" or "conditional".
- \`doc\`: one line on what it does, which completion shows.
- \`signature\` (optional): how completion shows a call, such as "twice(x int) → int".
- \`resolve\`: which argument types the function takes, what it returns, and how it computes it. Don't write it yourself: build it with \`kostka.functions.overloads\`.

## Overloads

\`kostka.functions.overloads(list, name)\` builds \`resolve\` from a list of overloads, each an object with:

- \`args\`: the SQL types of the arguments: "int", "float", "string", "bool", "date" or "timestamp".
- \`returns\`: the SQL type of the result.
- \`impl\`: a function from the arguments' values to the result. It never sees a null: a null argument makes the result null without calling it.

A call takes the first overload whose argument types match exactly, else the first they widen to (an int to a float, a date to a timestamp). A call that fits none is an error that names the function (\`name\`) and the types it takes.

## Values

A value reaches \`impl\` as JavaScript: an int or a float is a number, a string a string, a bool a boolean. A date is a number: whole days since 1970-01-01. A timestamp is a number: whole microseconds since 1970-01-01. \`impl\` returns a value of its \`returns\` type (an int must be a whole number), or null.

\`kostka.time\` has the microseconds in a second, a minute, an hour and a day: \`SECOND_US\`, \`MINUTE_US\`, \`HOUR_US\` and \`DAY_US\`.

## An example

This extension adds \`twice(x)\`, so that \`select twice(21)\` gives 42. The arguments are typed \`Value\` (a number, a string, a boolean or null), so tell TypeScript which one you have with \`as\`.

\`\`\`ts
import type { Kostka } from "kostka";

export default function install(kostka: Kostka): void {
  kostka.functions.register({
    name: "twice",
    category: "arithmetic",
    doc: "x times 2",
    signature: "twice(x int) → int",
    resolve: kostka.functions.overloads([
      { args: ["int"], returns: "int", impl: (x) => (x as number) * 2 },
    ], "twice"),
  });
}
\`\`\`

## This step

Register \`${SIGNATURE}\`. It gives the number of whole units from \`start\` to \`end\`, rounded toward zero: 90 minutes is 1 hour, and -90 minutes is -1 hour.

The units of this step: ${UNITS.slice(0, 7).join(", ")}. Each has a fixed length, so divide the difference by the microseconds in the unit, and round toward zero with \`Math.trunc\`. For any other unit, return null for now.
`,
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
      instructions: `## Calendar units

Add month, quarter and year. A month has no fixed length, so count calendar months instead.

Let \`m\` be (end's year - start's year) × 12 + (end's month - start's month). A month is complete only once \`end\` reaches start's day of the month and time of day:

- if \`end\` is after \`start\` but its day and time come before start's, take one off;
- if \`end\` is before \`start\` and its day and time come after start's, add one.

So 2024-01-31 to 2024-02-29 is 0 months.

A quarter is \`m / 3\` and a year \`m / 12\`, rounded toward zero.

## This step

Your code now has a stub of \`monthsBetween\` (where it said \`${stepMarker(2)}\`): write it, and call it for the calendar units. \`new Date(us / 1000)\` gives a JavaScript Date of a timestamp; read its parts in UTC (\`getUTCFullYear\`, \`getUTCMonth\`, …).
`,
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
      instructions: `## Behave like a built-in function

- A null argument gives null. An overload with \`impl\` already does this: \`impl\` never sees a null.
- A date argument counts from its midnight. kostka widens a date to a timestamp for you, since the overload asks for timestamps.
- The unit ignores case: 'Hour' is 'hour'.
- An unknown unit is an error, not null.

## Errors

To stop a query with an error, as \`date_trunc\` does for an unknown unit, throw a \`kostka.errors.ExecutionError\`. Its message is what the reader of the query sees, so say what was wrong and what to use instead:

\`\`\`ts
throw new kostka.errors.ExecutionError(\`unknown unit '\${unit}': use one of ...\`);
\`\`\`

Any other error your code throws stops the query too, but kostka reports it as a bug in your extension, with its line.

## This step

Make the four rules above hold. The error for an unknown unit lists the units. The last check runs a query over a table of trips, grouped by the hours each one took, on kostka and on the Spark-style engine.
`,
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
