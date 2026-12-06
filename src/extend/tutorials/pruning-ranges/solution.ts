// pruning_ranges: a rule that adds, next to a filter the statistics can't use, a range
// on the column that they can, so that file pruning skips files. The reference
// solution, as it is after step 3.
import type { ColumnRef, Expr, Kostka, Value } from "kostka";

export default function install(kostka: Kostka): void {
  const { Call, Cast, ColumnRef, Literal, and, call, conjuncts, isCall, literal } = kostka.expr;
  const { Filter, Scan, filter, rewritePlan } = kostka.plan;

  kostka.rules.register({
    name: "pruning_ranges",
    doc: "Adds a range on the column next to date_trunc, to_date and LIKE 'prefix%' filters, so that file pruning can skip files.",
    apply(plan) {
      return rewritePlan(plan, (node) => {
        if (!(node instanceof Filter) || !(node.child instanceof Scan)) return null;
        const parts = conjuncts(node.condition);
        // the fixpoint: add only what the filter does not have yet
        const have = new Set(parts.map((p) => p.toString()));
        const added: Expr[] = [];
        for (const range of parts.flatMap(rangeOf)) {
          if (have.has(range.toString())) continue;
          have.add(range.toString());
          added.push(range);
        }
        if (!added.length) return null;
        return filter(node.child, and(node.condition, ...added));
      });
    },
  }, { before: "file_pruning" });

  /** The comparisons on a plain column that hold for every row `e` holds for, or []
   * when `e` is not a conjunct the rule understands. */
  function rangeOf(e: Expr): Expr[] {
    if (!(e instanceof Call)) return [];
    const [left, right] = e.args;
    if (left === undefined || right === undefined) return [];
    if (e.name === "like") return prefixRange(left, right);
    const flipped = FLIP.get(e.name);
    if (flipped === undefined) return [];
    const onRight = literalOf(right);
    if (onRight !== undefined) return truncRange(left, e.name, onRight);
    // the literal on the left: L < f(c) is f(c) > L
    const onLeft = literalOf(left);
    if (onLeft !== undefined) return truncRange(right, flipped, onLeft);
    return [];
  }

  /** The value of a literal, or of a literal date kostka casts to a timestamp (as in
   * `date_trunc('day', ts) = date '2024-01-15'`); undefined when `e` is neither. */
  function literalOf(e: Expr): Value | undefined {
    if (e instanceof Literal) return e.value;
    if (e instanceof Cast && e.implicit && e.child instanceof Literal && e.child.type === "date" && e.type === "timestamp") {
      const days = e.child.value;
      return typeof days === "number" ? days * DAY_US : null;
    }
    return undefined;
  }

  /** The range for `target op value`, when target is date_trunc(unit, c) or
   * to_date(c) of a column c. */
  function truncRange(target: Expr, op: string, value: Value): Expr[] {
    const t = truncOf(target);
    if (t === null) return [];
    // a comparison with null is never true
    if (value === null) return [never(t.column)];
    if (typeof value !== "number") return [];
    const us = t.toUs(value);
    const [start, next] = unitAround(us, t.unit);
    const aligned = us === start;
    const at = (x: number) => literal(t.column.type === "date" ? x / DAY_US : x, t.column.type);
    const ge = (x: number) => call(">=", [t.column, at(x)]);
    const lt = (x: number) => call("<", [t.column, at(x)]);
    switch (op) {
      // f(c) is always the start of a unit, so it never equals one that is not
      case "=": return aligned ? [ge(start), lt(next)] : [never(t.column)];
      case "<": return [lt(aligned ? start : next)];
      case "<=": return [lt(next)];
      case ">": return [ge(next)];
      case ">=": return [ge(aligned ? start : next)];
    }
    return [];
  }

  /** The column of date_trunc(unit, c) or to_date(c), the unit it truncates to, and
   * how to read a value of the call's type in microseconds; null for anything else. */
  function truncOf(e: Expr): { column: ColumnRef; unit: string; toUs: (v: number) => number } | null {
    if (isCall(e, "date_trunc")) {
      const [unit, column] = e.args;
      if (!(unit instanceof Literal) || typeof unit.value !== "string" || !(column instanceof ColumnRef)) return null;
      const name = unit.value.toLowerCase();
      if (!UNITS.includes(name)) return null;
      // date_trunc keeps the column's type: a date is days, a timestamp microseconds
      if (column.type === "date") return { column, unit: TIME_UNITS.includes(name) ? "day" : name, toUs: (v) => v * DAY_US };
      if (column.type === "timestamp") return { column, unit: name, toUs: (v) => v };
      return null;
    }
    if (isCall(e, "to_date")) {
      const [column] = e.args;
      // to_date(c) is a date: the day of c
      if (column instanceof ColumnRef && column.type === "timestamp") return { column, unit: "day", toUs: (v) => v * DAY_US };
    }
    return null;
  }

  /** The range for `column LIKE pattern`: from the pattern's prefix to the prefix with
   * its last code point increased. */
  function prefixRange(column: Expr, pattern: Expr): Expr[] {
    if (!(column instanceof ColumnRef) || column.type !== "string") return [];
    const value = literalOf(pattern);
    if (value === null) return [never(column)];
    if (typeof value !== "string") return [];
    const chars = Array.from(value);
    const wildcard = chars.findIndex((ch) => ch === "%" || ch === "_");
    const prefix = wildcard < 0 ? chars : chars.slice(0, wildcard);
    if (!prefix.length) return [];
    const ge = call(">=", [column, literal(prefix.join(""), "string")]);
    // U+10FFFF can't be increased: drop it, and increase the code point before it
    const upper = [...prefix];
    while (upper.length && upper.at(-1) === MAX_CHAR) upper.pop();
    const last = upper.pop();
    if (last === undefined) return [ge];
    // `last` is one code point (Array.from splits a string into them), so it has one
    upper.push(String.fromCodePoint(last.codePointAt(0)! + 1));
    return [ge, call("<", [column, literal(upper.join(""), "string")])];
  }

  /** `c = NULL`: true for no row, so file pruning skips every file. The rule adds it
   * where the conjunct can't be true either. */
  function never(column: ColumnRef): Expr {
    return call("=", [column, literal(null, column.type)]);
  }
}

/** Each comparison, and what it is with its sides swapped. */
const FLIP = new Map([["=", "="], ["<", ">"], ["<=", ">="], [">", "<"], [">=", "<="]]);
/** The units date_trunc takes. On a date, the units below a day leave it as it is. */
const UNITS = ["year", "quarter", "month", "week", "day", "hour", "minute", "second"];
const TIME_UNITS = ["hour", "minute", "second"];
const MAX_CHAR = String.fromCodePoint(0x10ffff);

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
