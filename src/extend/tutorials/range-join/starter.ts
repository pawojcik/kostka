// range_join: a join strategy for a condition that puts a column of the probe side
// between two columns of the build side, as lo <= x AND x < hi. Your extension:
// kostka runs its install(kostka) when it is loaded.
import type { Expr, JoinInfo, Kostka, Value } from "kostka";

export default function install(kostka: Kostka): void {
  kostka.joins.register({
    name: "range_join",
    doc: "Sorts the build rows by lo and finds each row's matches of lo <= x < hi by binary search.",
    plan(join) {
      // TODO: find a lower bound (lo <= x or lo < x) and an upper bound (x <= hi or
      // x < hi), x a column of the probe side and lo and hi columns of the build side,
      // and return their positions; return null when the condition has no such range.
      return null;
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
