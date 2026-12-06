// The indexed join: a join with no equality keys, run with a join strategy
// (join-strategy.ts) instead of comparing every probe row with every build row.
//
// The build side (the join's right input) is broadcast: every probe split reads it
// whole. The first split on a worker that needs the index fetches every piece, calls
// the strategy's `build` on the rows (in the order of the pieces, which is what a
// candidate's position counts in), and keeps the index in the worker's cache
// (`ctx.cache`) until the coordinator releases the build buffer, as HashProbeOp keeps
// its hash table: other splits on that worker reuse it. The cache holds the rows and
// the index; memory holds as much for them as for a hash table with a key per row.
//
// For each probe row the strategy's `probe` gives candidates: positions in the build
// rows. Each is checked as it comes: a whole number in [0, n) for n build rows, given
// once, and at most n of them; a break is an ExtensionError naming the strategy (the
// count is checked first, so a probe that never ends stops there). The whole join
// condition is then evaluated on the pair, so a candidate that does not match is
// harmless. Output: each probe row followed by its matches, in the order `probe` gave
// them, in batches of at most batchRows; a left join pads a probe row that matched
// nothing with nulls.
//
// Cost (the CPU model, core/cost.ts): the nested loop's own costs (an insert per build
// row, a probe per probe row, an output row each), plus sorting the build rows
// (sortCost) and a binary search per probe row (searchCost), and one evaluation of the
// condition per candidate where the nested loop evaluates it on every pair. So an
// index whose probe gives every row costs a little more than the nested loop, and one
// that gives only the matches costs far less on a large join.

import { compilePredicate } from "../../../../core/compile.ts";
import type { Expr, Field } from "../../../../core/expr.ts";
import type { Row } from "../../../../core/types.ts";
import { ExtensionError, internal } from "../../../../core/errors.ts";
import { ENTRY_OVERHEAD, perRowBytes } from "../../../../core/rows.ts";
import { checkColumns } from "../../../../core/batch.ts";
import { COST, exprCost, searchCost, sortCost } from "../../../../core/cost.ts";
import type { Charged, ExecContext } from "../context.ts";
import type { OutputBuffer } from "../buffer.ts";
import { strategyName, type JoinStrategy } from "../join-strategy.ts";
import { Operator, emit, type OperatorInstance, type WholeInput } from "../operator.ts";

/** What a worker caches for an IndexedProbeOp: the build rows and their index. */
interface Built {
  readonly rows: readonly Row[];
  readonly index: unknown;
  readonly bytes: number;
}

export class IndexedProbeOp extends Operator {
  readonly build: OutputBuffer;
  readonly strategy: JoinStrategy;
  /** What the strategy's `plan` returned: frozen JSON data. */
  readonly plan: unknown;
  readonly how: "inner" | "left";
  readonly condition: Expr;
  readonly buildColumns: readonly Field[];
  private readonly matches: (row: Row) => boolean;
  /** Evaluating the condition once, in simulated ns. */
  private readonly conditionCost: number;

  constructor(build: OutputBuffer, strategy: JoinStrategy, plan: unknown, condition: Expr, how: "inner" | "left",
    left: readonly Field[], right: readonly Field[]) {
    super(left, [...left, ...right]);
    if (build.mode !== "broadcast") throw internal(`IndexedProbe reads a broadcast build side, not a ${build.mode} one`);
    this.build = build;
    this.strategy = strategy;
    this.plan = plan;
    this.how = how;
    this.condition = condition;
    this.buildColumns = right;
    this.matches = compilePredicate(condition, this.output);
    this.conditionCost = exprCost(condition);
  }

  label(): string {
    return `IndexedProbe(${this.strategy.name}, ${this.how})`;
  }

  override reads(): readonly OutputBuffer[] {
    return [this.build];
  }

  override wholeInputs(): readonly WholeInput[] {
    return [{ buffer: this.build, per: "all" }];
  }

  instance(me: Charged, next: OperatorInstance): OperatorInstance {
    let built: Built | null = null;
    let index: { rows: number; bytes: number } | null = null;
    let builds = 0, probes = 0, candidatesAll = 0, matchesAll = 0, padded = 0;
    const pad: Row = new Array(this.buildColumns.length).fill(null);
    // seen[i] === probes: build row i was a candidate of the current probe row already
    let seen = new Float64Array(0);
    const name = strategyName(this.strategy);

    const buildIndex = (ctx: ExecContext, holdKey: string): Built => {
      ctx.hold(holdKey, "hash", `P${ctx.pipeline} index of ${this.strategy.name} (cached)`, 0, me,
        " (with a broadcast join every worker holds the whole build side).");
      const rows: Row[] = [];
      for (const piece of ctx.input(this.build.index, 0)) for (const r of ctx.fetch(piece, me)) rows.push(r);
      const n = rows.length;
      ctx.cpu(n * COST.hashInsert + sortCost(n), me);
      const strategyIndex = this.strategy.build(rows, this.plan);
      const bytes = n ? Math.round(n * perRowBytes(rows) + n * ENTRY_OVERHEAD) : 0;
      ctx.grow(holdKey, bytes, me);
      ctx.note(me, `built the index of ${this.strategy.name}: ${n.toLocaleString("en")} rows, ${bytes.toLocaleString("en")} bytes`);
      ctx.tableBuilt(me, { partition: null, rows: n, keys: n, bytes, again: false },
        `W${ctx.worker} built the index of ${this.id} (${this.strategy.name}) and cached it: ${n.toLocaleString("en")} rows, ${bytes.toLocaleString("en")} bytes`);
      return { rows, index: strategyIndex, bytes };
    };

    const get = (ctx: ExecContext): Built => {
      if (built) return built;
      const c = ctx.cache(this.build.index, 0, `index:${this.id}`, (holdKey) => buildIndex(ctx, holdKey));
      if (c.hit) ctx.note(me, `reused the cached index of ${this.strategy.name} (${c.value.rows.length.toLocaleString("en")} rows)`);
      else builds++;
      built = c.value;
      index = { rows: built.rows.length, bytes: built.bytes };
      seen = new Float64Array(built.rows.length).fill(-1);
      return built;
    };

    /** The build row at candidate `c` of the probe row numbered `probe`, checked. */
    const candidate = (c: unknown, count: number, rows: readonly Row[], probe: number): Row => {
      const n = rows.length;
      if (count > n) throw new ExtensionError(`${name}: probe gave more than ${n} candidates for one row, the build side's row count: give each position at most once`);
      if (typeof c !== "number" || !Number.isInteger(c) || c < 0 || c >= n) {
        throw new ExtensionError(`${name}: probe gave the candidate ${typeof c === "string" ? JSON.stringify(c) : String(c)}, which is not a position in the build rows: give whole numbers from 0 to ${n - 1}`);
      }
      if (seen[c] === probe) throw new ExtensionError(`${name}: probe gave the candidate ${c} twice for one row: give each position at most once`);
      seen[c] = probe;
      // c is a whole number in [0, n), checked above
      return rows[c]!;
    };

    return {
      push: (ctx, batch) => {
        checkColumns(batch, this.input, "IndexedProbe");
        me.metrics.tookIn(batch);
        const { rows, index: strategyIndex } = get(ctx);
        const search = COST.hashProbe + searchCost(rows.length);
        let out: Row[] = [];
        let probed = 0, checked = 0;
        const flush = (): boolean => {
          ctx.cpu(probed * search + checked * this.conditionCost + out.length * COST.joinOutput, me);
          probed = 0;
          checked = 0;
          const done = out;
          out = [];
          return emit(me, this, ctx, next, done);
        };
        for (const lrow of batch.rows) {
          const probe = probes++;
          probed++;
          let matched = false, count = 0;
          for (const c of this.strategy.probe(strategyIndex, lrow, this.plan)) {
            count++;
            const rrow = candidate(c, count, rows, probe);
            candidatesAll++;
            checked++;
            const row = lrow.concat(rrow);
            if (!this.matches(row)) continue;
            matchesAll++;
            matched = true;
            out.push(row);
            if (out.length >= ctx.batchRows && !flush()) return false;
          }
          if (!matched && this.how === "left") {
            out.push(lrow.concat(pad));
            padded++;
          }
        }
        return flush();
      },
      finish: (ctx) => {
        built = null;
        next.finish(ctx);
      },
      // the workbench sums numbers over splits (builds: how many splits built the
      // index), and takes an object from the first split that has one
      state: () => ({ index, builds, probe_rows: probes, candidates: candidatesAll, matches: matchesAll, padded_rows: padded }),
    };
  }

  override describe() {
    return {
      strategy: this.strategy.name, doc: this.strategy.doc, how: this.how, plan: this.plan,
      build: `${this.build.name} (${this.build.mode})`, condition: this.condition.display(),
      build_columns: this.buildColumns.map((f) => f.label()),
    };
  }
}
