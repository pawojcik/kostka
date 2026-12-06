// range_join: a join strategy for a condition that puts a column of the probe side
// between two columns of the build side, as lo <= x AND x < hi. Its index is the
// build rows sorted by lo: a probe row's matches are found by binary search, and
// kept to the nested loop where the estimates say the index costs more. Your
// extension: kostka runs its install(kostka) when it is loaded.
import type { Expr, JoinInfo, Kostka, Value } from "kostka";

/** What plan decides: the positions of x in a probe row, and of lo and hi in a build
 * row, and whether each bound is inclusive (<=) or not (<). */
interface RangePlan {
  x: number;
  lo: number;
  hi: number;
  loInclusive: boolean;
  hiInclusive: boolean;
}

/** The build rows with no null bound, sorted by lo: their positions, their lo and hi,
 * and the widest interval (hi - lo). */
interface RangeIndex {
  order: number[];
  los: number[];
  his: number[];
  width: number;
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

  kostka.joins.register<RangePlan, RangeIndex>({
    name: "range_join",
    doc: "Sorts the build rows by lo and finds each row's matches of lo <= x < hi by binary search.",
    plan(join) {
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
      if (!worthIt(join)) return null;
      return { x, lo: lo.at, hi: hi.at, loInclusive: lo.inclusive, hiInclusive: hi.inclusive };
    },
    build(rows, p) {
      const order: number[] = [];
      let width = 0;
      rows.forEach((row, i) => {
        const lo = row[p.lo], hi = row[p.hi];
        // a row with a null bound never matches: it is not in the index
        if (typeof lo !== "number" || typeof hi !== "number") return;
        order.push(i);
        width = Math.max(width, hi - lo);
      });
      const loOf = (i: number) => rows[i]![p.lo] as number;
      order.sort((a, b) => loOf(a) - loOf(b));
      return { order, los: order.map(loOf), his: order.map((i) => rows[i]![p.hi] as number), width };
    },
    probe(index, row, p) {
      const x: Value = row[p.x] ?? null;
      // a null x matches nothing
      if (typeof x !== "number") return [];
      // binary search: the rows before `end` are the ones whose lo holds for x
      let end = 0, past = index.los.length;
      while (end < past) {
        const mid = (end + past) >> 1;
        const lo = index.los[mid]!;
        if (p.loInclusive ? lo <= x : lo < x) end = mid + 1;
        else past = mid;
      }
      // walk back while an interval that starts at lo can still reach x
      const out: number[] = [];
      for (let k = end - 1; k >= 0 && index.los[k]! >= x - index.width; k--) {
        const hi = index.his[k]!;
        if (p.hiInclusive ? x <= hi : x < hi) out.push(index.order[k]!);
      }
      return out;
    },
  });
}

/** Simulated nanoseconds in kostka's cost model: evaluating one node of an expression,
 * and one comparison of a sort or a binary search. */
const NODE_NS = 3;
const COMPARE_NS = 6;

/** The nodes of an expression: it, and its children's. */
function nodes(e: Expr): number {
  return 1 + e.children().reduce((n, c) => n + nodes(c), 0);
}

/** Whether the index costs less than the nested loop, by the estimates of `join`. */
function worthIt(join: JoinInfo): boolean {
  const m = join.leftRows, n = join.rightRows;
  const check = NODE_NS * nodes(join.condition);
  const search = n > 1 ? COMPARE_NS * Math.log2(n) : 0;
  const nestedLoop = m * n * check;
  // every worker sorts the build rows; each probe row costs a search and about one check
  const index = join.workers * n * search + m * (search + check);
  return index < nestedLoop;
}
