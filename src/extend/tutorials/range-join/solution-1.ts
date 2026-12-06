// range_join: a join strategy for a condition that puts a column of the probe side
// between two columns of the build side, as lo <= x AND x < hi. Your extension:
// kostka runs its install(kostka) when it is loaded.
import type { Expr, JoinInfo, Kostka } from "kostka";

/** What plan decides: the positions of x in a probe row, and of lo and hi in a build
 * row, and whether each bound is inclusive (<=) or not (<). */
interface RangePlan {
  x: number;
  lo: number;
  hi: number;
  loInclusive: boolean;
  hiInclusive: boolean;
}

/** Each comparison, turned around: lo < x is x > lo. */
const FLIP = new Map([["<", ">"], ["<=", ">="], [">", "<"], [">=", "<="]]);
/** The types whose values are numbers, so that hi - lo is a width. */
const NUMERIC = ["int", "float", "date", "timestamp"];

export default function install(kostka: Kostka): void {
  const { Call, ColumnRef, conjuncts } = kostka.expr;

  /** The position of the column `e` in `fields`, or -1 when it is not one of them. */
  const at = (e: Expr | undefined, fields: JoinInfo["left"]): number =>
    e instanceof ColumnRef && NUMERIC.includes(e.type) ? fields.findIndex((f) => f.id === e.id) : -1;

  kostka.joins.register({
    name: "range_join",
    doc: "Sorts the build rows by lo and finds each row's matches of lo <= x < hi by binary search.",
    plan(join): RangePlan | null {
      let x = -1;
      let lo: { at: number; inclusive: boolean } | null = null;
      let hi: { at: number; inclusive: boolean } | null = null;
      for (const c of conjuncts(join.condition)) {
        const flipped = c instanceof Call ? FLIP.get(c.name) : undefined;
        if (!(c instanceof Call) || flipped === undefined) continue;
        let [a, b] = c.args;
        let op = c.name;
        // turn it around so that the probe side's column is on the left: x op column
        if (at(a, join.left) < 0) {
          [a, b] = [b, a];
          op = flipped;
        }
        const p = at(a, join.left), r = at(b, join.right);
        if (p < 0 || r < 0 || (x >= 0 && p !== x)) continue;
        x = p;
        // x > lo and x >= lo give the lower bound; x < hi and x <= hi the upper one
        if (op === ">" || op === ">=") lo ??= { at: r, inclusive: op === ">=" };
        else hi ??= { at: r, inclusive: op === "<=" };
      }
      if (lo === null || hi === null) return null;
      return { x, lo: lo.at, hi: hi.at, loInclusive: lo.inclusive, hiInclusive: hi.inclusive };
    },
    // For now, the index is the rows, and every row is a candidate (step 2).
    build(rows) {
      return rows;
    },
    probe(index) {
      return index.map((_, i) => i);
    },
  });
}

// @step 3
