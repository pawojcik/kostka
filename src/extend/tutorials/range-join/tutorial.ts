// "A range join", in three steps: the reader writes one join strategy, range_join, for
// a join whose condition puts a column of the probe side between two columns of the
// build side. Step 1 has plan recognize the range (the starter's build and probe give
// every row, so the rows are right from the start); step 2 has build sort the rows
// and probe find a row's matches by binary search; step 3 has plan keep the nested
// loop where the estimates say the index costs more. The reader's code starts as
// starter.ts; step 3 adds the cost model's constants and a stub of worthIt at its
// marker. The checks are in checks.ts, and the reference solution after each step in
// solution-1.ts, solution-2.ts and solution.ts. The examples join the NYC taxi trips
// with the tutorial's own table of 15-minute slots (SLOTS), which "Try it in a query"
// creates.

import { stepMarker, type Tutorial } from "../../tutorial.ts";
import { SLOTS, STEP_1_CHECKS, STEP_2_CHECKS, STEP_3_CHECKS, STRATEGY, TABLES } from "./checks.ts";

/** The range of the examples: the slot each trip was picked up in. */
const SLOT_RANGE = "on t.pickup_time >= s.start and t.pickup_time < s.stop";

export const RANGE_JOIN: Tutorial = {
  id: "range-join",
  title: "A range join",
  summary: "Write a join strategy that finds the rows of lo <= x < hi in a sorted index, instead of comparing every pair, and keeps the nested loop where the index doesn't pay.",
  starter: "starter.ts",
  tables: TABLES,
  exampleTables: [SLOTS],
  steps: [
    {
      title: "Recognize the range",
      instructions: `## Joins with no equality

A hash join needs an equality between its two sides, such as \`t.zone = z.id\`: it puts the build side's rows in a hash table by their key, and looks up each probe row's key. A join on a range has none:

\`\`\`
select s.label, count(*) trips
from trips t join slots s on t.pickup_time >= s.start and t.pickup_time < s.stop
group by s.label
\`\`\`

So kostka runs it as a **nested loop**: every worker gets the whole build side (here the slots), and each probe row (here a trip) is checked against every build row. The operator view shows it as \`HashProbe(inner, 0 key(s))\`. With m probe rows and n build rows, that is m × n checks of the condition.

## Join strategies

An extension can offer another way, with \`kostka.joins.register(strategy)\`. For a join with no equality, kostka's planner asks each strategy whether it applies. One that does runs the join as \`IndexedProbe(<name>, inner)\` (or \`left\`), in three parts:

- \`plan(join)\`: looks at the join and returns how to run it, or \`null\` when the strategy does not apply. What it returns must be JSON data: numbers, strings, booleans, arrays and plain objects.
- \`build(rows, plan)\`: makes an index of the build side's rows, once on each worker.
- \`probe(index, row, plan)\`: gives, for one probe row, the positions in \`rows\` of the build rows that may match: the **candidates**.

kostka checks the whole condition on each candidate. So a candidate too many costs time but never gives a wrong row; a match left out is a wrong result.

The Spark-style engine does not use strategies: it still runs such a join as a nested loop, with the same rows.

## What plan sees

\`join\` has:

- \`how\`: "inner" or "left".
- \`condition\`: the whole join condition, an expression.
- \`left\` and \`right\`: the probe side's columns and the build side's, each a field with an \`id\`, a \`name\` and a \`type\`. A row is an array of values in that order, so a field's index in \`left\` is its position in a probe row.
- \`leftRows\` and \`rightRows\`: the optimizer's estimates of each side's rows, and \`workers\` (step 3).

In the condition, a column is a \`ColumnRef\` (in \`kostka.expr\`) whose \`id\` is the id of a field in \`left\` or in \`right\`: that says which side it is on. A comparison is a \`Call\` with a \`name\` ("<", "<=", ">", ">=") and two \`args\`. \`conjuncts(condition)\` gives the parts of \`a AND b AND …\`.

## An example

This strategy applies to a condition with a conjunct \`x < hi\`, x a column of the probe side and hi one of the build side. Its plan is the two positions; its index is the rows as they are, and its probe gives the rows whose hi is greater than x. It is right, but no faster than the nested loop: it still looks at every row.

\`\`\`ts
import type { Kostka } from "kostka";

export default function install(kostka: Kostka): void {
  const { Call, ColumnRef, conjuncts } = kostka.expr;

  kostka.joins.register({
    name: "below",
    doc: "The build rows whose hi is greater than x.",
    plan(join) {
      for (const c of conjuncts(join.condition)) {
        if (!(c instanceof Call) || c.name !== "<") continue;
        const [a, b] = c.args;
        if (!(a instanceof ColumnRef) || !(b instanceof ColumnRef)) continue;
        const x = join.left.findIndex((f) => f.id === a.id);
        const hi = join.right.findIndex((f) => f.id === b.id);
        if (x >= 0 && hi >= 0) return { x, hi };
      }
      return null;
    },
    build(rows) {
      return rows;
    },
    probe(rows, row, plan) {
      const x = row[plan.x];
      const out: number[] = [];
      rows.forEach((r, i) => {
        const hi = r[plan.hi];
        if (typeof x === "number" && typeof hi === "number" && x < hi) out.push(i);
      });
      return out;
    },
  });
}
\`\`\`

## This step

Your code registers \`${STRATEGY}\`, with a \`build\` and a \`probe\` that give every row for now: you make them fast in step 2. Write \`plan\`. It applies when the condition has, among its conjuncts:

- a lower bound: \`lo <= x\` or \`lo < x\`;
- an upper bound: \`x <= hi\` or \`x < hi\`;

where x is a column of the probe side, and lo and hi are columns of the build side, all of a type whose values are numbers (int, float, date, timestamp). Either side of a comparison may hold x: \`x >= lo\` is \`lo <= x\`, so turn a comparison around when x is on its right. \`x BETWEEN lo AND hi\` arrives as \`x >= lo AND x <= hi\`. Other conjuncts may sit beside the range: kostka checks them on each candidate.

Return the positions of x, lo and hi, and whether each bound is inclusive (\`<=\`) or not (\`<\`): \`{ x, lo, hi, loInclusive, hiInclusive }\`. Return null when there is no such range: one bound only, a bound from the probe side, or the bounds on two different columns of the probe side.

The probe side is the join's left input. A left join keeps its sides as written; for an inner join, \`join_reorder\` makes the smaller side the build side, so a range that comes out the other way round is not one for this strategy.
`,
      api: ["joins.register", "expr.ColumnRef", "expr.Call", "expr.conjuncts"],
      starter: null,
      solution: "solution-1.ts",
      checks: STEP_1_CHECKS,
      example: `select s.label, count(*) trips
from trips t left join slots s ${SLOT_RANGE}
where t.pickup_time < timestamp '2024-01-01 03:00:00'
group by s.label
order by s.label`,
    },
    {
      title: "A sorted index",
      instructions: `## Sorted by lo

Sort the build rows by lo. Then the rows whose lo holds for x (\`lo <= x\`, or \`lo < x\`) are the first ones, up to a point that a **binary search** finds in about log2(n) steps: look at the middle row; if its lo holds, the point is after it, else before it; and so on, halving the rows each time.

Not every row before that point matches: its hi must hold too (\`x < hi\`, or \`x <= hi\`). Rows may overlap, so the row just before the point is not the only match: walk back from it. But not to the start: record the widest interval, w = the largest hi - lo. A row whose lo is less than x - w has a hi less than x, so stop there. The rows you walk over are the candidates you give, and only those whose hi holds.

## Nulls

A row whose lo or hi is null matches no row: a comparison with null is never true. Leave it out of the index. A probe row whose x is null matches no row either: give no candidates.

## What it costs

In kostka's cost model, the nested loop costs one check of the condition per pair: m × n of them. The index costs a sort of the n build rows on each worker, one binary search per probe row, and one check per candidate. The operator view shows an IndexedProbe's candidates and matches. To see the nested loop instead, clear "join strategies" in the query tab's physical planner (the setting \`indexedJoins\`).

## This step

Write \`build\`: the positions of the rows with no null bound, sorted by lo, their lo and hi, and the widest interval. Then write \`probe\`: the binary search, and the walk back. \`build\` returns whatever \`probe\` needs: kostka gives \`probe\` what \`build\` returned, and the plan.
`,
      api: ["joins.register"],
      starter: null,
      solution: "solution-2.ts",
      checks: STEP_2_CHECKS,
      example: `select s.label, count(*) trips
from trips t join slots s ${SLOT_RANGE}
group by s.label
order by trips desc
limit 10`,
    },
    {
      title: "Is it worth it?",
      instructions: `## When the index costs more

The index pays for its sort once on each worker. With many probe rows, the sort is soon paid back; with few, comparing every pair costs less. \`plan\` can tell from the estimates: \`leftRows\` (m), \`rightRows\` (n) and \`workers\`.

In kostka's cost model, evaluating one node of an expression costs 3 ns, and one comparison of a sort or a binary search 6 ns. A check of the condition costs 3 ns × its nodes: \`lo <= x AND x < hi\` has 7 (the AND, two comparisons and four columns), so 21 ns. Then:

\`\`\`
check       = 3 × nodes(condition)
search      = 6 × log2(n)                  (0 when n <= 1)
nested loop = m × n × check
index       = workers × n × search  +  m × (search + check)
\`\`\`

The index's first part is the sort, on each worker; the second, a search per probe row and about one check of a candidate. Use the index only when it costs less than the nested loop; otherwise, return null from \`plan\`, and kostka runs the nested loop.

## This step

Your code now has the two constants, \`nodes\` and a stub of \`worthIt\` (where it said \`${stepMarker(3)}\`). Write \`worthIt\`, and call it in \`plan\` once you have found the range. A filter on the probe side makes m small: with one probe row, the nested loop wins; with a condition of many nodes, the index wins sooner.
`,
      api: ["joins.register"],
      starter: `/** Simulated nanoseconds in kostka's cost model: evaluating one node of an expression,
 * and one comparison of a sort or a binary search. */
const NODE_NS = 3;
const COMPARE_NS = 6;

/** The nodes of an expression: it, and its children's. */
function nodes(e: Expr): number {
  return 1 + e.children().reduce((n, c) => n + nodes(c), 0);
}

/** Whether the index costs less than the nested loop, by the estimates of \`join\`. */
function worthIt(join: JoinInfo): boolean {
  // TODO: the nested loop's cost and the index's, as the instructions give them
  return true;
}`,
      solution: "solution.ts",
      checks: STEP_3_CHECKS,
      example: `select s.label, count(*) trips, round(avg(t.distance), 2) avg_miles
from trips t join slots s ${SLOT_RANGE}
group by s.label
order by avg_miles desc
limit 10`,
    },
  ],
};
