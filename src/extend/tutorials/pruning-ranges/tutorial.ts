// "Skip files: predicates the statistics can use", in three steps: the reader writes
// one optimizer rule, pruning_ranges, which adds, next to a conjunct that file pruning
// can't read, a range on the column that it can. Step 1 has date_trunc and to_date
// compared with `=`, step 2 LIKE with a prefix, step 3 the other comparisons, literals
// that are not the start of a unit, the literal on the left, nulls, and what to leave
// alone. The reader's code starts as starter.ts (with unitAround written); step 2 adds
// a stub of prefixRange at its marker. The checks are in checks.ts, and the reference
// solution after each step in solution-1.ts, solution-2.ts and solution.ts.

import { stepMarker, type Tutorial } from "../../tutorial.ts";
import { RULE, STEP_1_CHECKS, STEP_2_CHECKS, STEP_3_CHECKS, TABLES } from "./checks.ts";

export const PRUNING_RANGES: Tutorial = {
  id: "pruning-ranges",
  title: "Skip files: predicates the statistics can use",
  summary: "Write an optimizer rule that adds a range next to date_trunc, to_date and LIKE 'prefix%' filters, so that file pruning skips the files they can't keep.",
  starter: "starter.ts",
  tables: TABLES,
  exampleTables: [],
  steps: [
    {
      title: "Ranges for dates",
      instructions: `## Rules

kostka compiles a query into a logical plan, and then rewrites the plan with its optimizer rules, one after another: \`filter_pushdown\`, \`file_pruning\`, \`join_reorder\`, \`projection_pushdown\` and \`topn\`. You can add a rule of your own with \`kostka.rules.register(rule, { before })\`. It runs just before the built-in rule \`before\` names, or after all of them when you leave \`before\` out. A rule is an object with:

- \`name\`: lower case letters, digits and _.
- \`doc\`: one line, which the query tab's list of rules shows.
- \`apply(plan)\`: returns \`{ plan, changed }\`: the plan it was given (with \`changed: false\`), or a new plan with the same output columns and the same rows. It never changes the plan it was given: plans and expressions are read only.

kostka runs \`apply\` again and again, until it returns \`changed: false\`. A rule that never does is stopped after 100 passes, and the query fails.

## File pruning

A table's rows are in data files, and the catalog keeps the smallest and largest value of each column in each file. \`file_pruning\` looks at a Filter directly above a Scan, and skips a file when one of the filter's conjuncts (the parts of its \`a AND b AND …\`) can't be true for any row in it. It understands a column compared with a literal, such as \`ts >= TIMESTAMP '2024-01-15 00:00:00'\`, but not a function of a column, such as \`date_trunc('day', ts) = DATE '2024-01-15'\`: that filter reads every file.

Yet every row \`date_trunc('day', ts) = DATE '2024-01-15'\` keeps has a \`ts\` from 2024-01-15 00:00 up to 2024-01-16 00:00. So your rule adds that range next to it:

\`\`\`
date_trunc('day', ts) = DATE '2024-01-15'
  AND ts >= TIMESTAMP '2024-01-15 00:00:00' AND ts < TIMESTAMP '2024-01-16 00:00:00'
\`\`\`

The conjunct stays, so the filter keeps the same rows: the range holds for every row it keeps. But now \`file_pruning\` can read the range, and skip the files that hold none of that day. Your rule runs before \`file_pruning\`, and after \`filter_pushdown\`, which moves the filters down onto the scans.

## Plans and expressions

\`kostka.plan\` has the plan's nodes. Test a node with \`instanceof\`:

- \`Filter\`: \`child\` and \`condition\`, a boolean expression.
- \`Scan\`: reads a table's files.
- \`filter(child, condition)\` makes a new Filter.
- \`rewritePlan(plan, fn)\` visits every node from the top down. Where \`fn\` returns a node, that node takes the place of the one it was given; where it returns null, the node stays. It returns \`{ plan, changed }\`, as \`apply\` does.

\`kostka.expr\` has the expressions' nodes:

- \`ColumnRef\`: a column: \`name\`, \`type\`, and \`id\`, which says which column it is.
- \`Literal\`: a constant: \`value\` and \`type\`. A date is a number of days since 1970-01-01, and a timestamp a number of microseconds.
- \`Call\`: a function or an operator: \`name\` ("=", "<", "like", "date_trunc", …) and \`args\`.
- \`Cast\`: \`child\` turned into \`type\`. kostka adds one where a date meets a timestamp: in \`date_trunc('day', ts) = DATE '2024-01-15'\`, the right side is a Cast (with \`implicit\` true) of a date Literal to a timestamp.
- \`conjuncts(e)\` gives the parts of \`a AND b AND …\`; \`and(a, b, …)\` puts parts together.
- \`call(name, args)\` makes a call, as \`call(">=", [column, literal(value, "timestamp")])\`; \`literal(value, type)\` makes a Literal.

Every expression has \`toString()\`, as the plan shows it: \`(ts#2 >= TIMESTAMP '2024-01-15 00:00:00')\`.

## The fixpoint

kostka runs your rule until it changes nothing. If it adds the range again on its next pass, and the next, it never stops. So add only what the filter does not have yet: two expressions are the same when their \`toString()\` is.

## An example

This rule adds \`c IS NOT NULL\` next to each \`c = literal\`. It adds nothing that is there already, so its second pass returns \`changed: false\`.

\`\`\`ts
import type { Expr, Kostka } from "kostka";

export default function install(kostka: Kostka): void {
  const { Call, ColumnRef, Literal, and, call, conjuncts } = kostka.expr;
  const { Filter, Scan, filter, rewritePlan } = kostka.plan;

  kostka.rules.register({
    name: "not_null_equals",
    doc: "Adds c IS NOT NULL next to c = literal.",
    apply(plan) {
      return rewritePlan(plan, (node) => {
        if (!(node instanceof Filter) || !(node.child instanceof Scan)) return null;
        const parts = conjuncts(node.condition);
        const have = new Set(parts.map((p) => p.toString()));
        const added: Expr[] = [];
        for (const p of parts) {
          if (!(p instanceof Call) || p.name !== "=") continue;
          const [c, l] = p.args;
          if (!(c instanceof ColumnRef) || !(l instanceof Literal)) continue;
          const notNull = call("is_not_null", [c]);
          if (have.has(notNull.toString())) continue;
          have.add(notNull.toString());
          added.push(notNull);
        }
        if (!added.length) return null;
        return filter(node.child, and(node.condition, ...added));
      });
    },
  }, { before: "file_pruning" });
}
\`\`\`

## This step

Register \`${RULE}\`, to run just before \`file_pruning\`. For each conjunct of a Filter directly above a Scan that is one of these, with a literal on the right, add a range on its column \`c\`:

- \`date_trunc(unit, c) = L\`, where \`unit\` is a string Literal and \`c\` a column of type date or timestamp: add \`c >= L AND c < N\`, where N is the start of the next unit. The unit ignores case.
- \`to_date(c) = L\`, where \`c\` is a timestamp column: \`L\` is a date, so add the range of that day.

The literal is a Literal, or a date Literal in an implicit Cast to a timestamp. Leave every other conjunct alone, and a null literal too, for now.

Your code has \`unitAround(us, unit)\`: for a timestamp \`us\`, it gives the start of the unit that holds it and the start of the next one, in microseconds. On a date column, turn days into microseconds (\`DAY_US\`), and the range back into days. \`date_trunc\` of a date to an hour, a minute or a second leaves it as it is, so take its range as a day.
`,
      api: ["rules.register", "plan.Filter", "plan.Scan", "plan.filter", "plan.rewritePlan", "expr.ColumnRef", "expr.Literal", "expr.Call", "expr.Cast", "expr.isCall", "expr.conjuncts", "expr.and", "expr.call", "expr.literal"],
      starter: null,
      solution: "solution-1.ts",
      checks: STEP_1_CHECKS,
      example: `select count(*) trips, round(avg(distance), 2) avg_miles
from trips
where date_trunc('day', pickup_time) = date '2024-01-15'`,
    },
    {
      title: "Ranges for prefixes",
      instructions: `## LIKE

\`c LIKE 'abc%'\` keeps the strings that start with "abc": in a pattern, % is any run of characters and _ is one character. Every string that starts with "abc" is at least "abc" and less than "abd", so the range is:

\`\`\`
c >= 'abc' AND c < 'abd'
\`\`\`

The prefix is the pattern up to its first % or _ (or all of it, when it has neither: \`c LIKE 'abc'\` is \`c = 'abc'\`). The upper bound is the prefix with its last character increased by one. A pattern that starts with % or _ has an empty prefix, and says nothing about where its strings start: add nothing.

## Characters

kostka compares strings by code point, and LIKE's _ is one code point, so work in code points, not in JavaScript's UTF-16 units: \`Array.from(s)\` gives the code points of \`s\`, \`ch.codePointAt(0)\` the number of one, and \`String.fromCodePoint(n)\` the character of a number.

The last code point, U+10FFFF, can't be increased. Drop it from the end of the prefix, and increase the one before it instead: every string that starts with "a" followed by U+10FFFF is less than "b". If nothing is left once they are dropped, the range has no upper bound: add only \`c >= prefix\`.

## This step

Your code now has a stub of \`prefixRange\` (where it said \`${stepMarker(2)}\`): write it, and call it for a conjunct \`c LIKE pattern\`, where \`c\` is a string column and the pattern a string Literal.
`,
      api: ["expr.call", "expr.literal", "expr.Literal"],
      starter: `  /** The range for \`column LIKE pattern\`: from the pattern's prefix to the prefix with
   * its last code point increased. */
  function prefixRange(column: Expr, pattern: Expr): Expr[] {
    // TODO: the prefix is the pattern up to its first % or _
    return [];
  }`,
      solution: "solution-2.ts",
      checks: STEP_2_CHECKS,
      example: `select z.zone, count(*) trips
from trips t join zones z on t.pickup_zone = z.zone_id
where to_date(t.pickup_time) = date '2024-01-15' and z.zone like 'Upper%'
group by z.zone
order by trips desc`,
    },
    {
      title: "The rest: other comparisons, nulls, and what to leave alone",
      instructions: `## Other comparisons

\`date_trunc(unit, c)\` is always the start of a unit. Let S be the start of the unit that holds L, and N the start of the next one (\`unitAround\` gives both). When L is the start of a unit, S is L.

- \`date_trunc(unit, c) = L\`: when L is the start of a unit, \`c >= L AND c < N\`, as before. When it is not, no row can be equal to it (see below).
- \`date_trunc(unit, c) < L\`: \`c < L\` when L is the start of a unit, else \`c < N\`.
- \`date_trunc(unit, c) <= L\`: \`c < N\`.
- \`date_trunc(unit, c) > L\`: \`c >= N\`.
- \`date_trunc(unit, c) >= L\`: \`c >= L\` when L is the start of a unit, else \`c >= N\`.

\`to_date(c)\` works the same way: it is the day of \`c\`.

## The literal on the left

\`DATE '2024-01-15' = date_trunc('day', ts)\` is the same as \`date_trunc('day', ts) = DATE '2024-01-15'\`, and \`L < f(c)\` is \`f(c) > L\`: turn the comparison around and go on as before.

## Filters that keep no row

\`date_trunc('day', ts) = TIMESTAMP '2024-01-15 12:00:00'\` keeps no row, and neither does a comparison with null, such as \`date_trunc('day', ts) = NULL\` or \`c LIKE NULL\`: it is never true. There, add \`c = NULL\`, which is never true either, so it can't change the rows. \`file_pruning\` knows a comparison with null is never true, and skips every file.

## What to leave alone

\`conjuncts\` gives only the parts joined by AND. A comparison inside OR or NOT is not one: \`date_trunc('day', ts) = DATE '2024-01-15' OR id = 3\` keeps rows of other days too, so a range on \`ts\` next to it would drop them. Leave such conjuncts alone, as your rule already does if it only looks at the conjuncts themselves. The same goes for \`<>\`, which a range can't describe.

## This step

Add the other comparisons, the literal on the left, and \`c = NULL\` where the conjunct keeps no row. Every query of the checks runs with your rule and without it, on both engines, and must give the same rows as SQLite.
`,
      api: ["expr.call", "expr.literal", "expr.conjuncts"],
      starter: null,
      solution: "solution.ts",
      checks: STEP_3_CHECKS,
      example: `select date_trunc('day', pickup_time) day, count(*) trips
from trips
where date_trunc('week', pickup_time) >= date '2024-01-22'
group by date_trunc('day', pickup_time)
order by day`,
    },
  ],
};
