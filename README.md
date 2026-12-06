# kostka

*kostka* is Polish for a small cube (and a die): the OLAP cube, kept small enough to
learn from.

A small analytical database for learning how query engines work. Tables are
versioned sets of immutable Parquet files, described by a SQLite catalog. Queries
are SQL `SELECT`s, compiled into a typed logical plan and optimized by rules; an
**engine** then plans and runs the optimized plan step by step on a **simulated
cluster** of nodes. kostka's own engine plans pipelines and runs them with a
coordinator and workers, Trino-style; a Spark-style engine cuts the same plan into
stages and runs them as tasks with a driver and executors. Everything runs in the
browser (the workbench, in `docs/`) and in Node (tests, scripts).

```ts
import { openDatabase } from "./src/node.ts";

const db = openDatabase();                       // in memory; openDatabase("data") keeps it
await db.createTable("foo", [["a", "int"], ["b", "int"], ["s", "string"]]);
await db.append("foo", [{ a: 11, b: 2, s: "x" }, { a: 3, b: 4, s: "y" }]);
const r = await db.query("select a + b as c from foo where a > 10");
// r.columns: [{ name: "c", type: "int" }], r.rows: [[13]]
```

TypeScript run directly by Node (type stripping, Node 24 or later). Dependencies:
`hyparquet` / `hyparquet-writer` (Parquet), `@sqlite.org/sqlite-wasm` (the catalog in
the browser; Node uses the built-in `node:sqlite`), Preact, CodeMirror 6 and uPlot
(the workbench). `npm test` runs the local tier of the tests (about 47 to 51 s on
a Raspberry Pi), `npm run test:changed` only the test files a change reaches,
`npm run test:full` every test (see [Tests](#tests-test)), `npm run typecheck` the
type checker, `npm run lint:prose` the width of the changed lines of prose,
`npm run build` builds the workbench into `docs/`. On every push to `main`, GitHub
Actions (`.github/workflows/deploy.yml`) runs the type check and the full tiers of
the tests and of the model checks, as parallel jobs, and if they pass, builds the
workbench and deploys `docs/` to GitHub Pages. On a push to a task branch
(`task/**`) it runs the same checks, without building or deploying. The built files
are not committed.

## Layout

The code is split by phase. Each layer only imports from the layers above it in this
list. The shared layers (everything but `engines/`) know an engine only through
`execution/engine.ts`; `src/node.ts` and the workbench's worker give a Database every
engine there is (`engines/index.ts`), and the UI imports everything. The two engines
never import each other. Only the UI (and the tests) import `extend/`.

```
src/
  core/         types and values, errors, bound expressions, functions, hashing,
                the categories of time, the CPU cost model and row sizes (plain
                models, used by engines' operators and the cluster alike), and the
                kernels every engine's operators share: batches, the hash table,
                aggregate state in two phases (accumulators), row order, and a value
                step by step (history)
    functions/  the function registry, scalar functions and operators, casts, aggregates
  catalog/      table metadata in SQLite: tables, snapshots, files, per-file statistics
  storage/      file stores (memory, Node, OPFS), Parquet data files, statistics
                and sketches, the table writer, the TableReader engines read files with
  sql/          the compiler front end: lexer, parser, AST, analyzer, logical plan
    optimizer/  rules, cardinality estimates
  cluster/      the simulated cluster every engine runs on (infrastructure): settings
                and IO profiles, the Cluster that builds the machines, nodes
                (cores, network, disk) and the threads that run on them, the
                accounts of memory and disk space, each node's metrics, blocks and
                the data plane, the event loop and its history
  execution/    the seam: what an engine is, an Execution, the state every engine
                shows (ExecState), and the registry of engines
  api/          Database (tables + loaders + queries) and CompiledQuery
  engines/      the engines (index.ts lists them)
    kostka/     kostka's engine: engine.ts (its settings and kinds of step)
      physical/   the physical planner, pipelines, output buffers, splits, operators,
                  the ExecContext operators run in
        operators/  scan, streaming (filter, project, limit), aggregate, join, sort,
                  buffer sinks and sources, runtime filters
      coordinator/  the coordinator, its QueryState and recovery (domain)
      worker/   workers: split queues, prefetch, their pieces, the cache (domain)
      protocol.ts  commands and events
      sim.ts    SimExecution: the coordinator, and its workers placed on the nodes
      trace.ts  exportTrace: a run in the terms of the model (tla/)
      unit-context.ts  the context a split (or a prefetch) runs in: time, IO, pieces
    spark/      the Spark-style engine: engine.ts (its settings and kinds of step)
      physical/   the planner, the Spark operators (operators/), the cut into jobs
                  and stages, the TaskContext operators run in
      driver/   the DAGScheduler, the TaskScheduler and the MapOutputTracker (domain)
      executor/ executors: task slots, the block manager, task memory (domain)
      protocol.ts  commands and events
      sim.ts    SparkExecution: the driver, and its executors placed on the nodes
  loaders/      CSV import, column generators, the users/orders sample's queries,
                NYC taxi, SSB and TPC-DS data and queries
  node.ts       openDatabase on Node, with every engine
  extend/       extensions: the extension API (the `kostka` object), the scope of
                an install, the loader (TypeScript source to a module), the
                tutorials (tutorials/) and their checks
  ui/           the workbench: Session (in a Web Worker), RPC, the check worker
                (a tutorial step's checks), the SQL editor, the Preact app (app/;
                each engine's own views in app/engines/)
test/           mirrors src/; results are checked against SQLite (node:sqlite)
tools/build.mjs builds the workbench (esbuild) into docs/
tools/tla.mjs   npm run tla: model-checks tla/ with TLC (a pinned tla2tools.jar)
tools/tla-traces.ts  runs queries and turns their traces into the model's steps
tools/test.ts   npm test: the local test tier, in 2 groups side by side
tools/affected-tests.ts  npm run test:changed: only the test files a change reaches
tools/prose-width.ts  npm run lint:prose: changed lines of prose fit their width
tools/ci.ts     CI's parallel jobs: groups of test files, one job per model check
tla/            the TLA+ model of kostka's coordinator protocol (KostkaProtocol.tla),
                its instances (MC*.tla, MC*.cfg), its known bugs (KNOWN.md),
                mutations/: copies with one rule broken, that TLC must catch, trace
                validation (KostkaTrace.tla), and bad-traces/: runs edited into
                ones the model must reject
docs/           GitHub Pages: the built workbench (not committed), plus the taxi data,
                engine-comparison.html and spark-job-lab.html
.github/        the workflow that tests, builds and deploys to GitHub Pages
adr/            decisions (ADRs): the significant changes finished projects made
work/           planned work: a project's spec, tasks, stats and learnings
LEARNINGS.md    lessons from earlier projects, read with AGENTS.md
```

A query goes through:

```
SQL ─parse─▶ AST ─analyze─▶ logical plan ─rules─▶ optimized plan ─engine─▶ an Execution
kostka: optimized plan ─physical planner─▶ pipelines + output buffers
        ─coordinator─▶ splits ─workers─▶ result
spark:  optimized plan ─planner─▶ Spark plan ─cut─▶ jobs and stages
        ─driver─▶ tasks ─executors─▶ result
```

## Cross-cutting semantics

### Types and values

| type | value in a row | notes |
|---|---|---|
| `int` | JS number, a safe integer | ±(2^53 − 1); arithmetic that leaves the range fails (`ExecutionError`) |
| `float` | JS number, finite | NaN and ±∞ are errors |
| `string` | JS string | compared by code point |
| `bool` | `true` / `false` | never interchangeable with numbers |
| `date` | number: days since 1970-01-01 | |
| `timestamp` | number: µs since 1970-01-01 00:00 UTC | naive, no time zone |

Every column is nullable (`null`). Rows are arrays of values; what a number means
comes from its column's type, which the analyzer knows for every expression. This is
how integers are emulated over JS numbers: the type, not the value, says a number
is an int, and int operators check their results.

Type names accept aliases (`integer`, `bigint` → int; `double`, `real` → float;
`text`, `varchar` → string; `boolean` → bool).

**Implicit conversions** (widening) are only `int → float` and `date → timestamp`
(midnight). A comparison, `IN`, `CASE`, `COALESCE` or arithmetic finds the common
type of its arguments by widening; anything else is an `AnalysisError`
("'+' expects (int, int) or (float, float), got (string, int)"). A string literal
compared with a date or timestamp is parsed as one at analysis. Every other
conversion is an explicit `CAST`; a cast that cannot exist is an analysis error, a
value that cannot convert (`CAST('x' AS int)`) an execution error.

`int / int` is a float. `%` takes the dividend's sign. Division by zero fails.

### Nulls

Functions and operators return null when an input is null, except `coalesce`,
`is_null`, `is_not_null` and the three-valued `and` / `or` / `not`. A filter (WHERE,
HAVING, ON) keeps a row only when its condition is TRUE. `x IN (…)` is null when x
is null, or when no element matches and one is null. Group keys and DISTINCT treat
nulls as equal; join keys never match a null.

### Identifiers

Table and column names are `[A-Za-z_][A-Za-z0-9_]*`. Keywords and names are
case-insensitive, and names are case-preserving (as in DuckDB or Spark):
`select A from FOO f where F.b > 1` reads table `foo` and its columns `a` and `b`,
and the output column is called `a`, as the catalog spells it, unless aliased.
`"double quotes"` allow a keyword as a name and ignore case too. So the catalog
refuses a table `FOO` next to `foo` and a table with columns `id` and `ID`, and an
append matches columns by name ignoring case (`addObjects`, CSV append). The
catalog compares table names with `COLLATE NOCASE` under a unique index; one made
before names ignored case that holds two such tables fails to open, naming them. `DATE` and `TIMESTAMP` are keywords only before a string or `(`, so a
table or column can be called `date` without quotes.

### Errors

Every error kostka raises on purpose is a `KostkaError` (`core/errors.ts`):
`CatalogError` (`TableExistsError`, `TableNotFoundError`), `SchemaError` (bad table
definitions or values on load), `SqlError` (`ParseError`, `AnalysisError`, each with
the span of the offending text), `ExecutionError` (`OutOfMemoryError`),
`CommitConflictError`, and `ExtensionError` (an extension that can't be installed,
or whose function failed in a query; see Extending kostka). Anything else is a bug
(`internal()`).

### Row order

Row order is part of the result **only when the query ends in an ORDER BY**, and
then only by its keys: rows with equal keys may come out in any order. Without one,
the order of rows, groups and join matches depends on which worker ran which split
when. LIMIT without ORDER BY keeps *some* n rows.

## SQL (`sql/`)

One `SELECT` statement:

```
query     := [WITH name [(cols)] AS (query), ...] select
select    := SELECT [DISTINCT] item, ... [FROM from] [WHERE expr]
             [GROUP BY expr, ...] [HAVING expr]
             [ORDER BY expr [ASC|DESC] [NULLS FIRST|LAST], ...] [LIMIT int]
item      := * | name.* | expr [[AS] alias]
from      := source (, source | [INNER | LEFT [OUTER] | RIGHT [OUTER] | CROSS] JOIN source [ON expr])*
source    := table [FOR VERSION AS OF int | FOR TIMESTAMP AS OF 'ts'] [[AS] alias]
           | (query) [AS] alias [(cols)] | cte name
expr      := literals (int, float, 'string', TRUE/FALSE, NULL, DATE '…', TIMESTAMP '…'),
             columns (name, alias.name), + - * / % ||, = <> != < <= > >=,
             AND OR NOT, IS [NOT] NULL, [NOT] IN (…), [NOT] BETWEEN, [NOT] LIKE,
             CASE [x] WHEN … THEN … [ELSE …] END, CAST(x AS type), f(args),
             aggregates: count(*), count(x), sum, avg, min, max
```

No DDL or DML: tables are created and loaded through the API and the workbench.
Not supported: `count(DISTINCT x)` (use a subquery with `SELECT DISTINCT`),
subqueries in expressions, window functions, set operations, `OFFSET`.

- **Lexer** (`lexer.ts`) and **parser** (`parser.ts`, recursive descent) produce an
  AST (`ast.ts`) whose nodes carry their span in the text.
- **Analyzer** (`analyzer.ts`) resolves every name (tables at one pinned snapshot,
  CTEs, subqueries, columns, `*`), checks types, and builds the logical plan in the
  clauses' logical order: FROM → WHERE → GROUP BY / aggregates → HAVING → SELECT →
  DISTINCT → ORDER BY → LIMIT. GROUP BY and ORDER BY may use select aliases and
  positions, HAVING select aliases; a FROM column of the same name wins over an alias. Aggregates are only allowed in SELECT, HAVING and ORDER BY of a grouped
  query; non-aggregated columns must be group keys. Constant expressions are folded
  (so `CAST('x' AS int)` as a literal is an analysis error). A derived output name is
  the expression's text without balanced outer parentheses.
- Every table is read at **one version for the whole query**: the current one, or
  the one `FOR VERSION / TIMESTAMP AS OF` names.

### Expressions (`core/expr.ts`, `core/compile.ts`)

Bound expressions are typed trees of nodes implementing the `Expression` interface:
`type`, `children()`, `withChildren()`, `compile(ctx)` (its evaluator; the
`CompileContext` resolves column slots and compiles children) and `format(child,
ids)` (its text). The kinds are `Literal`, `ColumnRef`, `Call` (a scalar function
bound to its argument types), `AggCall` (an aggregate, likewise bound), `Case`,
`Cast`, `Alias`, all subclasses of `Expr`; nothing dispatches on the node's class to
compile or print it, so a new kind is one new class. Columns are referenced by
**expression id**, never by position: every scan column and every computed column
gets a fresh id, so rewrites can move expressions between plan nodes without
renumbering. A `Field` (qualifier, name, id, type) describes a column of a node's
output. Operators compile expressions into closures once, resolving ids to row
slots for the layout they receive.

### Functions (`core/functions/`)

A registry of `ScalarFunction`s by name; the parser maps operators to names (`+`,
`=`, `and`, `neg`, `is_null`, `concat`, `in`, `like`, …). A `ScalarFunction` has a
name, category, doc and `resolve(argTypes)`, which binds it to the call's argument
types as a `BoundFunction`: the result type, the types the arguments are cast to,
and `compile(argEvaluators)`. `overloads([...])` builds `resolve` from a table of
signatures, picking the one the call's types match exactly, else widen to; each
gives a null-propagating `impl` (wrapped by `strict`) or its own `compile`. Adding a
function is one `register({...})` call; it then shows up in completion and the
reference. `register` replaces a function of the same name silently; an extension
adds functions from outside the source tree, through a scope that refuses a name
that exists and can remove them again (`unregister`): see Extending kostka
(`extend/`).

Built in: arithmetic and comparisons; `and or not`; `coalesce nullif`; strings
`upper lower length trim ltrim rtrim contains starts_with ends_with replace
substring/substr concat`; dates `to_date to_timestamp date_add date_diff date_trunc
year month day hour minute day_of_week minutes_between`; numbers `abs round floor ceil`.

Aggregates (`aggregates.ts`) are `AggregateFunction`s whose `resolve(argType)` gives
a `BoundAggregate`, defined by a **state**: a fixed list of typed values with
`init`, `add`, `merge` and `result`. Because they run in two phases the
state travels through an output buffer like any other columns. Built in: `count`,
`sum`, `avg`, `min`, `max`. Adding one is a `registerAggregate({...})`.

### Logical plan (`plan.ts`)

Immutable nodes, each with its output `schema`:

```
Scan(table, snapshot, columns, files)   reads one pinned snapshot
Filter(child, condition)
Project(child, exprs)
Aggregate(child, keys, aggs)            output = keys, then aggregates
Join(left, right, kind, condition)      inner, left, cross (the analyzer turns a right
                                        join into a left join with the sides swapped)
Sort(child, keys)
Limit(child, n)
TopN(child, keys, n)                    Sort + Limit, made by a rule
```

`Distinct` is an Aggregate with keys only.

### Optimizer (`optimizer/`)

A `Rule` (`name`, `doc`, `apply(plan) → {plan, changed}`) rewrites a plan into an
equivalent one: the same output columns and rows (and their order, if the plan
sorts). `optimize` runs each rule to a fixpoint, in order, recording every changed
plan and the time of every pass for the workbench. A query can run any subset of
the rules; with none, the analyzed plan runs as written. A rule still reporting a
change after 100 passes (`MAX_ITERATIONS`) is an internal error, or an
`ExtensionError` for an extension's rule.

The rules live in a **registry** (`rules.ts`): `allRules()` is the list `optimize`
runs, the built-in rules below in their order (`BUILT_IN_RULES`), with the rules
extensions added. `registerRule(rule, before)` puts a rule just before the
built-in rule `before` names (after any rule put there earlier), or after every
rule when `before` is null; `unregisterRule(name)` removes it again. Only an
added rule can be removed. A name twice or an unknown `before` is a bug (an
assertion): `extend/` checks what an extension gives first.

1. **filter_pushdown**: moves filters toward the scans: through projections
   (substituting computed columns), sorts, into the matching side of joins (inner
   joins both sides; outer joins only the preserved side), below aggregates for
   conjuncts on group keys; merges adjacent filters, turns a cross join plus an
   equality into an inner join.
2. **file_pruning**: drops the files of a scan that its filter cannot keep a row of,
   judged from per-file min/max, null counts and bloom filters. The filter stays.
3. **join_reorder**: for each region of inner/cross joins, dynamic programming over
   connected subsets of its leaves (bushy trees allowed), minimizing the summed
   estimated intermediate rows; the smaller side becomes the build (right) side.
4. **projection_pushdown**: every node keeps only the columns someone above uses;
   scans read only those columns.
5. **topn**: `Limit(Sort)` → `TopN`.

**Cardinality** (`cardinality.ts`) estimates rows and distinct counts from the
catalog's statistics of the files a scan still reads: row counts, null counts,
min/max (one histogram bucket per file) and merged HyperLogLog sketches; standard
selectivities for equality, ranges, LIKE and IN; join sizes from distinct counts.
Errors of 2× are normal.

## Catalog (`catalog/`)

Table metadata in SQLite, behind a small synchronous `SqlDb` interface so the same
code runs on `node:sqlite` and on sqlite-wasm in a browser worker (OPFS, SAH-pool
VFS, so no COOP/COEP headers are needed).

```
tables        id, name, dir (its folder in the file store)
snapshots     table, version, created_us, operation, detail, schema (JSON)
files         path, rows, bytes, added_in version, removed_in version (or null)
file_columns  per-file column statistics: min, max, nulls, distinct, HLL, bloom
settings      key -> JSON value (file_rows)
```

- A **commit** is one SQLite transaction that appends a snapshot, adds files and
  marks removed ones. It is optimistic: if a file it removes is no longer live, it
  fails with `CommitConflict` and the writer retries from the new snapshot.
- A snapshot's files are those added at or before it and not removed at or before
  it. Nothing is purged, so every version stays readable.
- **Revert** adds a new snapshot listing an old version's files again.
- `created_us` is strictly increasing per table, so `FOR TIMESTAMP AS OF` is exact.
- Data files are not the catalog's business: writers write them first, and a
  dropped table's folder is deleted by the caller.

## Storage (`storage/`)

- **FileStore**: async read/write/delete/list of relative paths
  (`<table dir>/<file>`), with atomic writes. In memory (tests, a page without OPFS),
  a local folder (Node), the browser's origin-private file system (OPFS, in the
  worker, through sync access handles).
- **Data files** are Parquet with one row group (`parquet.ts`, hyparquet):
  int → INT64, float → DOUBLE, string → UTF8, bool → BOOLEAN, date → INT32 DATE,
  timestamp → INT64 TIMESTAMP(MICROS). Readers decode only the columns they need.
  An INT64 outside ±2^53 is an error.
- **Statistics** (`stats.ts`, `sketch.ts`), computed when a file is written: min, max,
  null count, exact distinct count, a HyperLogLog sketch (P = 10, ~3% error; for a
  float column only when the file has at most 1,024 distinct values), and for
  strings a bloom filter (~1% false positives).
- **TableWriter** (`writer.ts`): `create`, `replace` (new schema, only the new files;
  history stays) or `append` (the current schema). It takes rows in any number of
  `add` calls, writes a file each time it holds `file_rows` rows (a setting, default
  8,192), and commits all of them as **one snapshot**. Append compacts: live files
  smaller than `file_rows` are read and rewritten with the new rows, so every file
  but the last is full. Tables are loaded, not edited: no update or delete.

## Loaders (`loaders/`)

- **CSV** (`csv.ts`): RFC 4180 parsing (quoted delimiters, quotes and newlines);
  each column's type inferred from all its values (the first of int, float, bool,
  date, timestamp every non-null value parses as; else string). The caller can
  rename, retype or drop columns before the rows are written (create, replace or
  append). Options: delimiter, header, null values, a decimal separator (`.` or `,`),
  a thousands separator (none, `,`, `.`, space, `'`; groups of three digits), and
  date and timestamp format patterns (`formatParser`: YYYY YY, MMM MM M, DD D, HH H,
  hh h with A for AM/PM, mm, ss, S… for fractions, Z for an offset; other characters
  literal; ISO 8601 when empty).
- **Generators** (`generators.ts`, `random.ts`): seeded (sfc32) value generators per
  column (sequences, ranges, choices, names, dates, …), with defaults from the
  column's name and type. The same seed gives the same rows everywhere.
- **NYC taxi** (`taxi/`): real data, shipped with the workbench as two Parquet
  files in `docs/taxi/` (2.2 MB) and fetched when loaded: 100,000 yellow taxi trips of
  January 2024 sampled at random from the TLC trip records (trips), in pickup order,
  and the 265 taxi zones (zones). `tools/taxi-sample.ts` cuts the sample from the
  published files. 9 example queries with SQLite references; one (tips above the average
  for the payment type) joins on a skewed key, to show skew with a shuffle join.
- **SSB** (`ssb/`): the Star Schema Benchmark's lineorder fact table and its four
  dimensions (date, customer, supplier, part) with seeded data following the SSB
  domains: yyyymmdd date keys, 25 nations in 5 regions with 10 cities each, 5
  manufacturers × 5 categories × 40 brands (every brand has parts), integer money
  columns. lineorder is 6M × scale rows in order-date order; the dimensions have
  minimum sizes so the selective queries return rows at small scales. The 13 standard
  queries (flights 1-4) are the examples, with plain-language explanations.
- **TPC-DS** (`tpcds/`): the 24 tables of the TPC-DS schema with every column,
  filled with seeded data whose keys and domains follow the specification closely
  enough for the standard queries to return rows (it is not dsdgen). Row counts are
  scale × the SF 1 counts (date_dim and time_dim are always full). 13 example
  queries follow TPC-DS queries 1, 3, 7, 15, 19, 34, 43, 55, 65, 93, 96, 99 and a
  shuffle-heavy one; where kostka's SQL needs another shape (q1 uses a CTE instead
  of a correlated subquery) the original is kept as `reference` and the tests check
  both give the same rows on SQLite.

## Physical planning (`engines/kostka/physical/`)

The **physical planner** (`planner.ts`) turns an optimized plan into **pipelines**
(`source → operator* → sink`) joined by **output buffers**. It reads no data.

```
Scan               ScanSource starts a pipeline
Filter, Project    appended to the current pipeline
Limit              appended where the pipeline reads one split; else a local Limit,
                   a gather that needs n rows, and a final Limit reading it whole
Join               the build (right) side ends in an output buffer:
                   - broadcast (no keys, or (workers − 1) × build ≤ probe by estimate,
                     or forced): the probe side continues the current pipeline
                   - shuffle: both sides are shuffled by key into N partitions; a new
                     pipeline reads the probe side's partitions
                   HashProbeOp joins; an inner join can add runtime filters.
                   A join with no equality keys asks the join strategies; with
                   one that applies, IndexedProbeOp joins instead
Aggregate          PartialAggregateSink shuffles partial states by key (gathers them
                   for a global aggregate); MergeAggregateSource starts the next pipeline
Sort / TopN        SortSink / TopNSink write sorted runs to a gather buffer;
                   MergeSortSource merges them
root               ResultSink
```

kostka's settings (a query's `settings`; `planner` is their old name, still accepted)
are the planner's: `shufflePartitions` (N, or the default "auto": 2 × workers),
`joinStrategy` (auto, broadcast, shuffle), `runtimeFilters` (on) and `indexedJoins`
(on: a join with no equality keys asks the join strategies, below). The engine
checks them when the query starts: an unknown setting or value fails with a
KostkaError. kostka runs one worker on each node, so the plan is made for as many
workers as nodes. A new logical node is supported by `registerPlanner(kind, fn)`.

**Join strategies** (`join-strategy.ts`) are the hook for how a join with no
equality keys runs. Such a join has no hash keys, so `HashProbeOp` puts the whole
build side in one bucket and checks the condition on every pair: a nested loop. A
`JoinStrategy` (`{ name, doc, plan, build, probe }`) can do better: for an inner or
left join with a condition and no keys, the planner asks the registered strategies
(`registerJoinStrategy`, `unregisterJoinStrategy`), in the order they were
registered, and the first whose `plan(join)` returns non-null is used. `join` is a
`JoinInfo`: the join's type, its whole condition, each side's columns, the
optimizer's row estimates and the number of workers. The plan must be JSON data
(else an `ExtensionError` naming the strategy); it is copied, frozen, into an
`IndexedProbeOp`, and the build side is broadcast as for any join with no keys. With
no strategy registered, or none that applies, the plan is as it was. Joins with keys
never ask, and with the setting `indexedJoins` off no join does, so the same query
can be compared with the nested loop. Strategies come from extensions
(`kostka.joins.register`); the Spark-style engine does not use them.

### Operators (`operator.ts`)

A `PhysicalOperator` is an immutable **spec**: input and output `Field`s, a
`label()`, a JSON `describe()` of its configuration, and the output buffers it reads
or writes. The plan is what every worker gets; nothing in it changes while a query
runs. A worker creates an **instance** of each operator **per split** and drives
it:

```
source.open(ctx, split)
while (batch = source.next(ctx)) if (!head.push(ctx, batch)) break
head.finish(ctx)        passed down the chain: the end of the split, sinks flush
```

**A split is self-contained**: no operator state outlives it. Whatever a sink holds
(partial groups, a sort buffer, a top-n heap, rows not yet written) is written when
its split ends, so everything a split produced is known when it is done, and a split
can be run again on another worker and produce the same output. The one thing a
worker keeps across splits is a **cache**: hash tables and join strategies' indexes
built from a build side (read-only, and always rebuildable from their buffer). `push`
returning false ends the split early (a full Limit). A source instance may load what
a split needs first (`prepare`, async: reading a data file). Instances report what
they held or did with `state()`.

To add an operator: subclass `Operator`, `Source` or `Sink`, implement `instance()`
and `describe()`, give a source its `reading()` (what the coordinator makes splits
from), and emit it from the planner.

Operators never see workers, clocks or other splits. They report the work they do
to the **ExecContext** (`context.ts`): modelled CPU, bytes read from storage, memory
they hold, pieces they write to the pipeline's output buffer, pieces they fetch,
keys they collected for a runtime filter, result rows; the infrastructure places it
in time.

- **Scan**: one split per data file; reads only its columns; storage time for its
  share of the file's bytes. A scan with no columns (`count(*)`) opens no file.
- **Filter, Project**: streaming.
- **Limit**: counts within its split. Where a pipeline has several splits, the
  planner makes it two-phase: a local Limit per split, a **gather** buffer that
  needs only n rows (`enough`), and a final Limit in a pipeline that reads the
  gather as one split. Once the gather holds n rows the coordinator gives out no
  more of the producer's splits, except those recovery put back to run again.
- **Aggregate**: `PartialAggregateSink` folds a split's rows into groups
  (first-seen order) and at the end of the split writes each group's key and states
  to its partition. `MergeAggregateSource` reads one **whole** partition per split
  (a group's states must meet in one place) and emits the results. A global
  aggregate gathers into one partition, read even when empty.
- **Join** (`HashProbeOp`): the build side is a buffer the probe split reads whole:
  every piece (broadcast) or those of the split's partition (shuffle). The worker
  builds the table the first time a split needs it and keeps it in its cache
  (`ctx.cache`) until the coordinator releases the build buffer; other splits of
  that partition on that worker reuse it. Inner, left (a probe row with no match
  gets nulls) and cross joins. A join can multiply rows, so it emits its output in
  batches of at most batch rows, never one array for a whole input batch.
- **Indexed join** (`IndexedProbeOp`): a join with no keys, run with a join
  strategy. The first split on a worker that needs it fetches the broadcast build
  side, calls the strategy's `build` on the rows, and keeps the rows and the index
  in the worker's cache until the build buffer is released, as `HashProbeOp` keeps
  its table (memory holds as much as for a hash table with a key per row). For each
  probe row, `probe` gives candidates: positions in the build rows. Each must be a
  whole number in [0, n), given once, at most n of them; a break is an
  `ExtensionError` naming the strategy. The whole condition is checked on each
  candidate, so a candidate too many costs time but never a wrong row; a left join
  pads a probe row that matched nothing. The workbench shows it as
  `IndexedProbe(<strategy>, inner|left)`, with the plan, the index's rows, and the
  probe rows, candidates and matches.
- **Runtime filters**: an inner join's build splits collect their keys and report
  them with `SplitDone`; when the build pipeline is done the coordinator merges
  them, skips the probe scan's files whose min/max cannot hold a key, and sends the
  keys with the probe pipeline's splits, which drop rows right after the scan.
- **Sort / TopN**: each split sorts its rows (or keeps its best n in a heap) and
  writes one sorted run to a gather buffer; `MergeSortSource` reads every run as
  one split and merges them k-way, stopping after n rows for a TopN.

### Output buffers, outputs and splits (`buffer.ts`)

- **Output buffer**: where a pipeline's sink writes, for the pipelines after it.
  Mode shuffle (N partitions by a stable hash of the key, `hash.ts`, the same in
  Node and every browser), broadcast (one partition, read whole by every reader)
  or gather (one partition, read as one split). The buffer belongs to the
  pipeline, but its contents are **partial and spread out**: each worker holds
  what the splits it ran wrote.
- **Piece**: rows of one partition written at once (a batch's worth, or the rest
  at the end of the split), kept by the worker that wrote it in memory, or on its
  disk once spilled, until the buffer is released. Others know a piece only by its
  **PieceRef**: id, buffer, partition, worker, split, rows, bytes.
- **Output**: what one split wrote to one partition: `(split, partition)`, its
  pieces, rows and bytes. Outputs are the coordinator's unit of lineage: it knows
  which split made every output, and which splits read it.
- **Partitioning**: the buffers whose partition p must meet in one place share a
  partitioning (a shuffle join's build and probe sides). The coordinator assigns
  each partition of a partitioning to one worker, its **owner**; every split of p
  goes there.
- **Split**: the unit of work, of scheduling and of recovery. A **file split** is
  one live data file of a scanned table. A **buffer split** is (buffer, partition,
  outputs it reads). A split knows its rows and bytes and where its data is
  (shared storage, or the outputs it reads), never the rows themselves. Splits
  name outputs, not pieces: an output made again after a failure has new pieces,
  and the splits reading it do not change.
- When a buffer is sealed, the coordinator **cuts** its reader's splits from the
  outputs: per partition, outputs are joined up to `splitRows`, or all of a
  partition goes into one split for a reader that needs it whole (an aggregate's
  merge, a gather). N is the lever against big partitions.

### CPU time

A cluster setting, `cpu`, chooses where an operator's CPU time comes from:

- **measured** (the default): the time its code actually took. The runtime wraps
  every operator instance; the run context keeps a stack of the operators running
  and charges the time between two events (an operator called or returning, IO
  charged) to the one on top, so an operator gets its own time, not that of the
  operators it pushes rows to. Decoding a data file is async, so the scan times it
  while the file loads and charges it when its split runs. Measured time varies
  between runs, and so may the schedule.
  Browsers coarsen `performance.now()` (to 100 µs without cross-origin isolation,
  which GitHub Pages cannot enable), so very short calls are noisy; their sum is
  still about right.
- **model** (`core/cost.ts`): computed from rows and rough per-row nanoseconds for a
  columnar engine on one core: scan decode, filter, project, hash insert (≈ 1.2
  probes), hash probe, sort (n log n), merge, output row (≈ 0.3), and so on. A
  join's residual condition costs one evaluation of the expression per candidate
  pair, so a nested loop (a join with no keys) pays for every pair. An indexed join
  pays the nested loop's insert per build row, probe per probe row and output rows,
  plus a sort of the build rows (n log2 n comparisons), a binary search per probe
  row (log2 n comparisons), and one evaluation of the condition per candidate: an
  index that gives every row costs a little more than the nested loop, and one that
  gives only the matches far less. Every run of a query takes the same simulated
  time and has the same schedule.

IO time is always computed, from bytes and the IO profile.

## Execution (`execution/`, `cluster/`, `engines/kostka/`)

A query runs on an **engine** (`execution/engine.ts`). An engine takes the optimized
plan, plans it in its own way and runs it on the shared simulated **cluster**
(`cluster/`): nodes with cores, a network interface, a disk, memory and blocks,
threads that run units of work on them, an event loop and a history of steps. The
API, the Session and the workbench's shared views see only what every engine has (an
`Execution` and its `ExecState`); each engine's own objects pass through its state to
its own views. A query picks its engine by name
(`engine`: `kostka`, the default, or `spark`); an unknown name fails with
`UnknownEngineError`, which lists the engines there are.

kostka's engine is the rest of this section. Its execution is a small distributed system. Its **domain** is the coordinator and the
workers, which talk only by messages; the **infrastructure** around them carries the
messages, keeps time, stores data, runs the work and notices when a worker is gone.
Today the infrastructure is a simulation in one thread; real transport, threads and
IO could replace it without touching the domain.

```
SQL ─parser─▶ analyzer ─▶ optimizer ─▶ physical planner ─▶ coordinator ─commands─▶ workers
                                                                    ◀──events───
```

The model has few concepts: **pipelines** (with the barrier between them), **output
buffers** with their **partitions** and **owners**, **outputs** (what a split wrote
to a partition), **splits** and **workers**. There are no tasks: every worker has
the whole plan and can run a split of any pipeline. "P1 on W0" is just the splits
of P1 that W0 runs.

### The domain

- **Coordinator** (`engines/kostka/coordinator/`), one per query. It owns the **QueryState** and is
  the only one that knows the whole query; it never reads rows (except the result):
  - workers: which are up, and which are gone (`ClusterState`);
  - pipelines: waiting, running, done (and running again while it remakes lost
    outputs);
  - splits: status (pending, queued, done, skipped, failed), the worker it went to,
    attempts, why; a pending split is **blocked** while an output it reads is not
    available;
  - output buffers: every output (split, partition, pieces, rows, bytes, worker)
    and whether it is available, lost or released; status empty, filling, sealed,
    released;
  - partition owners per partitioning; runtime filter keys; per-operator metrics
    from the split reports; the result rows, by split.
- **Workers** (`engines/kostka/worker/`), one on each node: worker *n* is on node
  *n*. Each has the plan, a queue of splits per pipeline, its pieces of every output
  buffer and its cache of hash tables (and join strategies' indexes), one of each for
  the node. It holds at most 2 × cores splits, queued or running, of every pipeline
  together (one running and one next per core), and asserts it on each `AddSplits`. A
  piece's rows are a block of its node. The worker runs up to one split per **core**
  of its node at once, each on a thread of its own: when a thread is free, the split
  that arrived first starts on it. Its running splits take turns on the node's cores,
  network and disk only when they are busy. Each running split has its own operator
  instances, and pays for what its memory spills. A hash table two running splits
  need is built once: the first builds and caches it, and the second waits for it
  (`wait:table` on the timeline) or uses it, if it is built.
- **Prefetch**: while its splits run, the worker reads ahead the input of the
  splits it has queued, the oldest first, one split at a time, on a thread of its
  own (its **prefetch** lane on the timeline, after its cores): the bytes of a
  split's data file, and the pieces it reads that are on other nodes (the pieces of
  a build side only while its hash table is not in the cache; a piece on its own
  node costs no network, so it is not read ahead). The prefetch uses the node's
  storage, network and disk like a split does, and waits for them when a running
  split uses them, but no core: so it reads while the cores compute. Each part it
  reads is a block its memory manager holds: in memory if there is room, else on the
  node's disk, else it is not read at all. A split that starts reads what was
  prefetched from the worker's copy: from memory for free, or from the node's disk
  (a spill read) if it went there, and waits (`wait:prefetch`) for a part still
  being read; it reads the rest itself, so it pays only the IO that is left. A copy
  of a piece stays usable when the piece's node stops after it was read: the split
  finishes with it. A piece not read yet when its node stopped (not prefetched, or
  still being read then) fails the split with `SplitFailed` (lost), as before. A
  split's prefetched blocks are freed when it ends or fails; when the worker's own
  node stops they are gone with it. A prefetch never fails the query.
- **The worker's memory manager** (`worker/memory.ts`) decides what spills. The
  worker holds its pieces, the input it prefetched, and its state (hash tables,
  groups, sort buffers) there, within its **memory share**: all of its node's memory.
  It reserves what it holds on the node's memory and disk accounts, through an
  interface it defines (`NodeAccount`). When something new doesn't fit, prefetched
  blocks go to the node's disk first (or are dropped, if the disk has no room for
  them: their split reads that input itself), then pieces spill, oldest first; a
  piece that still doesn't fit goes straight to disk, dropping prefetched blocks
  there if that makes it fit; state that cannot fit fails the split that holds it
  (only that one: the others go on) with `OutOfMemoryError`, naming the share ("W0
  (on node 0) ran out of memory: a hash table needs 3.0 MB, but only 1.0 MB of its
  4.0 MB are free … Give the workers more memory …"), and a piece that doesn't fit on
  the disk with the disk's `OutOfDiskError`. A prefetch goes into memory only if it
  fits without pushing anything out. The simulation runs a worker's splits one after
  another, even when their times overlap on two cores, so the state of two running
  splits is never held at once: each may use the node's whole memory. The pieces they
  wrote, and the prefetched blocks, stay held, and count against it.

Commands (coordinator → worker) and events (→ coordinator), `engines/kostka/protocol.ts`:

| command | |
|---|---|
| `AddSplits` | splits of one pipeline for its queue, while the worker holds at most 2 × cores splits not done, of every pipeline together; with the pieces of each output they read, the pieces of the build sides they read whole, and the pipeline's runtime filter keys |
| `ReleaseBuffer` | free its pieces of a buffer and the hash tables built from it: every reader is done |

| event | |
|---|---|
| `SplitDone` | a split ran: the pieces it wrote (its outputs), the runtime filter keys it collected, result rows, and a report (time, per-operator metrics) |
| `SplitFailed` | the error; or that a piece it read was gone (its worker was), so it can run again later |
| `WorkerGone` | from the infrastructure, not a worker: a worker is gone with its node, with everything it held and every split running or queued on it |

Everything a split did reaches the coordinator in one `SplitDone`, so a split is
either known to be done, with all its outputs, or not done at all.

### The flow

1. **Submit**: the coordinator gets the physical plan and the workers; every worker
   has the plan.
2. **Pipeline ready** (every pipeline it depends on is done): the coordinator makes
   its splits: data files (skipping files the runtime filters rule out), or splits
   cut from the sealed input buffer's outputs. For a buffer read it assigns the
   partitioning's partitions to workers (most bytes held first, balanced).
3. **Assignment**: the coordinator gives each worker splits with `AddSplits` while it
   holds fewer than 2 × cores splits that are not done (queued, running, or done
   but not reported yet), of every pipeline together: one running and one next
   per core. The room goes to the running pipelines in the order they became
   ready. File splits go to any worker (a fair share at first), offered to the
   least loaded workers first (by the rows of splits queued on them across every
   pipeline, so independent pipelines of a split or two each spread out instead of
   piling on W0); a partition's splits go to its owner. A worker pulls nothing: it
   runs what is queued. The coordinator checks the limit before it sends an
   `AddSplits`, and the worker again when it gets one.
4. **`SplitDone`**: the coordinator records the outputs, and the place the split
   freed goes to its pipeline first, then to the others. A worker with nothing left
   gets a partition that has not started on its owner (no stealing of started
   partitions): the partition moves.
5. **Pipeline done** (every split done or skipped): its output buffer is sealed;
   runtime filter keys are merged; buffers every reader is done with are released
   (`ReleaseBuffer`); waiting pipelines may become ready. The query is done when
   every pipeline is.
6. A gather that has **enough** rows for a Limit: the producer's pending splits
   that were never sent are skipped, at the `SplitDone` that made it hold enough,
   before the place the split freed is given out (so none of them is sent). A
   pending split sent before still runs: recovery may have put it back to make an
   output a reader still needs, and a skipped split never runs again. A **failure**
   (`SplitFailed` with an error) stops the query.

### Recovery

When a worker is gone (`WorkerGone`; no new workers are provisioned) the
coordinator recovers from **lineage**, without restarting the query:

1. The worker's queued splits go back to pending.
2. Its outputs are **lost**. An output is still **needed** if a split that is not
   done reads it (or, for a build side, the partition still has probe splits to
   run); a released output is needed again the same way. The split that made a
   needed output runs again (pending, attempt + 1), and its own pipeline is
   running again; a split that runs again may need outputs that are lost or
   released, and so on back to the scans. Outputs nobody needs stay lost.
3. Partitions it owned move to the workers left (balanced); the new owner builds
   its hash tables again from the build side.
4. Splits queued on other workers that read a lost piece fail with `SplitFailed`
   (a lost piece), and go back to pending.
5. A pending split is blocked until every output it reads is available again; when
   the outputs are made again (new pieces, same `(split, partition)`) it runs.
6. Result rows are kept by split, so a split's rows are never counted twice. The
   query fails when no worker is left.

### Infrastructure: the cluster (`cluster/`) and the simulation (`sim.ts`)

The cluster is shared by every engine. It is built once, before the engine starts:
`CompiledQuery.start()` makes a `Cluster` (`cluster.ts`) from the query's
`ClusterConfig` and gives it to the engine, which places its own runners on its
nodes and builds no node itself. `engines/kostka/sim.ts` places a worker on each
node, with a thread per core of the node, and connects the coordinator and the
workers to it.

- **Cluster** (`cluster.ts`): the nodes, numbered from 0, and the data plane.
  `thread(node)` starts a thread on a node; `stop(n)` marks a node gone. A node that
  does not exist is a `RangeError` that names the nodes there are ("there is no node
  5; the cluster has nodes 0 to 1").
- **Nodes** (`node.ts`): `nodes` simulated machines. Each has its memory and disk
  space as **accounts** (`account.ts`), its blocks (`blocks.ts`), and four
  **resources** that are booked separately (`resource.ts`):

  | resource | what it is | priced by |
  |---|---|---|
  | **cores** | `cores` of them; each does one thread's CPU work at a time | CPU time (measured, or the cost model) |
  | **network in** | table reads, and bytes from other nodes or the scheduler | latency and MB/s of the IO profile; a table read: the storage's latency, at the slower of the storage's and the network's MB/s |
  | **network out** | bytes the node sends: to the scheduler, and the blocks other nodes read from it | the network's latency and MB/s |
  | **disk** | spilling, and reading spilled data back | the disk's latency and MB/s |

  The network in, the network out and the disk each do one transfer at a time; the
  interface is full duplex, so sending and receiving don't wait for each other.

  **The node accounts for memory and disk; each engine decides what spills.** An
  account (`memory`, and `diskSpace` for the disk's capacity) reserves bytes, frees
  them, and refuses a reservation that doesn't fit with `OutOfMemoryError` or
  `OutOfDiskError`: "node 0 ran out of disk: spilling … needs 2.0 MB, but only 512 KB
  of its 16.0 MB are free", then the engine's advice. It decides nothing else: what
  to keep in memory, what to move to disk and when is the memory manager's of each
  engine (kostka's worker, Spark's executor), in that engine's domain.

  **A transfer between two nodes books both ends.** When a unit on node A reads a
  block that node B holds, the transfer needs A's network in and B's network out at
  the same time. It starts at the earliest time, from the unit's cursor on, when
  both are free for as long as it takes, and holds both. So a node that serves its
  blocks to many readers makes them take turns on its network out (the later ones
  wait, in a `wait:network` segment), while its own reads, on its network in, are
  not slowed by that. B counts the bytes in its `network_out`, A in its
  `network_in`. Messages to and from the scheduler, and table reads, book only the
  node's own end: the scheduler and the shared storage are not machines here.
- **Threads** (`thread.ts`): an engine starts the threads it needs on a node (kostka
  one per core and one for prefetches, Spark one per task slot). A thread runs one
  **unit** of work at a time (for kostka, a split or a prefetch), on its own clock.
  A thread is not a core: its unit asks the node for each piece of work in turn,
  and each piece starts at the earliest time, from the unit's cursor on, when its
  resource is free for as long as it takes. So a unit waits for a core only for its
  CPU work, for the network only for its transfers, and for the disk only for its
  disk IO, and it holds no core while it waits for or does IO. A unit is laid out
  as segments of CPU, storage read, network, spill write and spill read, and the
  time it waited is a **wait** segment that names what it waited for: `wait:cpu`,
  `wait:network` or `wait:disk`; or `wait:table`, for a hash table another unit on
  the node is building, or `wait:prefetch`, for its input another unit is reading
  ahead for it (`Unit.waitUntil`: it holds no resource meanwhile). A unit that did
  work ahead for another (kostka's prefetch) counts in its node's time, not in its
  runs. On a node with 2 cores and 6 threads, at most 2 units do CPU work at once;
  the others wait for a core, or use the network or the disk meanwhile.
- **Transport and executor** (`loop.ts`, the `EventLoop`): events go through a queue
  ordered by simulated time, so the scheduler (kostka's coordinator) handles them in
  the order they happened; commands reach a node at once. A thread runs a unit when
  it has one, starting at the later of its clock and when the unit arrived; the loop
  always does the earliest thing that can happen (an event to deliver first on a
  tie, then a unit to start). So nothing is booked before the loop's time, and every
  resource of every node forgets the bookings that ended before it. That is the
  loop's time, not the node's own clocks: a reader on another node may book a node's
  network out at a time before them.
- **Metrics** (`metrics.ts`): every node records every piece of work it books (the
  resource, when it started and ended, the bytes it moved, and the step it was
  booked in) and every change of its memory and disk accounts (when, and the bytes
  used after it). `Node.metrics(at, buckets, until)` cuts the time from 0 to `until`
  into `buckets` equal spans and gives, counting only what was recorded up to step
  `at`, seven series:

  | series | each span's value |
  |---|---|
  | `cpu` | the busy core time in it, divided by `cores` times its length: 0 to 1 |
  | `network_in`, `network_out` | the bytes the node received or sent in it, per second |
  | `disk_read`, `disk_write` | the bytes the node read from or wrote to its disk in it, per second |
  | `memory`, `disk` | the highest bytes used in it, of its memory and of its disk space |

  A piece of work spreads its bytes evenly over its time; one that took no time
  (the `none` IO profile) puts them all in the span its instant falls in. So the
  series are exact: a CPU span times `cores` times the span's length sums to the CPU
  time booked, a byte rate times the span's length to the bytes moved, and the
  highest memory value is the account's peak. An account change made by a unit
  happens at that unit's time on its thread, one made outside a unit (a command the
  engine handles) at the loop's time; a change is never stamped before the one
  before it, because a unit runs ahead of the loop on its thread's own clock, and
  so the series follow the account and never go over its capacity. A query with no
  work (an empty table) gives series of zeros. A node stopped at time t did nothing
  after t: from the step it was stopped in on, its memory and disk used are 0 (in
  its frame too), and its series are 0 in every span from t on. That includes work
  its threads had booked past t (units run ahead of the loop): those units are lost
  with the node and run again on another one, so a piece of work that spans t keeps
  only its part before t. The steps before the stop still show what was known then.
  The other nodes' series don't change: a node that read a block from the stopped
  node over a transfer that ends after t keeps the whole transfer, because its unit
  ran and its rows count.
- **History** (`loop.ts`): every step with its messages, and for every node right
  after it two frames: the machine's (`Node.frame`), and the engine's view of what
  runs on it (kostka: its workers; Spark: its executors). A node the step did not
  touch shares both with the step before. The history tells every node which step
  it is recording, for its metrics. `History.nodesAt(at)` gives every node's frame
  right after step `at` with its metrics: 120 spans (`METRIC_BUCKETS`) from 0 to the
  elapsed time then (`History.elapsedAt(at)`: the step's time, or the latest
  thread's clock if later), the same spans for every node. Every engine's
  `state(at)` takes its `nodes` and `elapsed_ms` from there, so no engine computes
  metrics itself.
- **Data plane** (`blocks.ts`): a node reads a block from the node holding it, and
  the data plane names that node: a transfer that books both nodes' networks if it
  is another node, disk time if it was spilled; no network on the same node; `BlockLostError`
  if that node is gone (kostka's worker sees it as a lost piece).
- **Failures**: `stopNode(n)` stops a node just before the next thing happens: its
  events not yet delivered are lost with it, its memory and disk are empty, and
  kostka's coordinator gets `WorkerGone` for the worker on it.
- **Table storage**: data files are read from shared storage over the node's
  network in (storage time, counted in the node's `network_in` bytes too).
- **Settings** (`config.ts`): they describe only the machines. Nodes (1 to 64, the
  workbench offers 1, 2, 4 and 8), cores per node (1 to 64, default 1; kostka runs
  one thread per core, the Spark-style engine one per task slot), memory per node
  (default 2 MB), disk per node (default 16 MB), an IO profile (cloud, fast, slow,
  none: bandwidth and latency of shared storage, local disk and network), batch rows
  (the size of a batch, and of the pieces a sink writes; default 4,096), split rows,
  CPU time (measured or model). The small memory default makes the larger examples
  spill now and then. A setting the cluster does not have is refused. `workers`, the
  old name of `nodes` from when a worker was a machine, is refused too, with an error
  that says to give `nodes` for the machines and `cores` for the cores of each.

### The Execution API (`execution/engine.ts`, `execution/registry.ts`)

An engine, and what starting a query on it gives:

```ts
interface Engine {
  name: string; label: string;              // "kostka", "kostka (pipelines)"
  steps: StepKindInfo[];                    // its kinds of step: who takes them, labels, docs
  unitSteps: string[];                      // the steps where a unit ran ("process")
  start(q: { optimized, reader, cluster, settings }): Execution;  // plans on the given Cluster; runs nothing
}

interface Execution {
  readonly engine: string; readonly done: boolean; readonly elapsedNs: number;
  step(): Promise<boolean>;      // the next step
  wave(): Promise<number>;       // steps until each thread with work ran one unit
  runConcurrent(): Promise<void> // until the work running now is done
  run(): Promise<Row[]>;
  stopNode(n: number): void;     // a failure, now
  result(): Row[]; rows(): readonly Row[];
  explain(): string;             // the engine's physical plan, as text
  readonly events: readonly ExecEvent[];  // every step so far; the first is there at once
  state(at?: number): ExecState;          // the query right after step `at`, plain data
  progress(): { done: number; total: number };
}
```

`ExecState` has what every engine shows: `engine`, `at`, `events`, `event`, `done`,
`failed`, `elapsed_ms`, `next`, `cluster` (its settings), `nodes` (each node's frame,
the machine only: status, its cores, each thread's clock, time by category, bytes,
memory and disk, and its `metrics`: 120 spans of the 7 series above), `units`
(each unit on its node and thread: start, end, label, group, failure, segments)
and `result_rows`; then the engine's own objects (kostka: `workers`, each with the
node it is on, its cores and the split running on each, its queues (with what was
prefetched for each split), cache and what its memory manager holds; pipelines,
splits, buffers, filters, the log; Spark: `executors`, each with the node it is on,
its slots and what its memory manager holds; operators, joins, jobs, stages, tasks,
shuffles, the log).
`Engines` (`registry.ts`) holds the engines a Database was given, by name.

kostka's `SimExecution` is its coordinator, its workers and the simulation above;
`stopWorker(w)` stops the node worker `w` is on.

Nothing runs until it is stepped. The history is the message log, grouped into
**steps** (`ExecEvent`: seq, simulated ms, kind, text, the node it happened on (null
for the scheduler), `refs`: what it concerns in the engine's terms (kostka: pipeline,
split, buffer, partition), and its messages). kostka's splits are its units of work,
so its steps are about splits:

| step | messages |
|---|---|
| `start` | the query is submitted; a plan estimated to produce more than a billion rows at any node (`MAX_PLAN_ROWS`) is refused at once: the next step is `failed`, naming the node, and for a cross join, `filter_pushdown` |
| `plan` | a pipeline is ready: its splits are made (files, or cut from outputs), partitions get owners |
| `assign` | `AddSplits` to a worker |
| `process` | a worker ran a split: `SplitDone` (or `SplitFailed`) |
| `split_done` | the coordinator handles a `SplitDone`: outputs, filter keys, result rows; it refills the worker's queue |
| `split_failed` | the coordinator handles a `SplitFailed`: the split goes back to pending (it read a lost piece) |
| `pipeline_done` | buffer sealed, filters merged, `ReleaseBuffer`s |
| `enough` | a `split_done` after which a gather holds enough rows for its Limit: the splits never sent are skipped, then the worker's queue is refilled |
| `worker_gone` | `WorkerGone`, and the recovery it starts |
| `done`, `failed` | |

`state(at)` is the query right after any step, with no cap: what the coordinator
knows (workers, pipelines, splits, outputs, owners, filters, operator metrics, what
it decided and why) next to what each worker holds (memory, disk, pieces, cached
tables, its clock and time). What only grows (splits, outputs, units, pieces) keeps
the step it appeared at, values that change keep their history by step, and the
rest is kept per step as a frame that shares what the step did not touch with the
frame before.

## The model (`tla/`)

The protocol between the coordinator and the workers has many parts that meet:
splits made when a pipeline is ready, workers with room for 2 × cores splits,
attempts, events that arrive late, outputs lost with a node, splits that run again
from lineage, buffers sealed and released. The tests run queries and stop nodes,
but they see only the orders of events the simulation happens to produce. A bug
that needs a rarer order (an event of an old attempt arriving after its split ran
again, a node stopping while a pipeline runs again) could go unseen.

So the protocol also has a **model** in TLA+ (`tla/KostkaProtocol.tla`). TLA+
describes a system as a **state** and the **steps** that may change it. **TLC**, its
model checker, takes a small instance (`tla/MC*.tla` and `tla/MC*.cfg`), explores
**every** order of steps, and checks the properties in every state it reaches. A model
checks the design, not the code: its names follow the code (`coordinator/state.ts`)
so the two can be read side by side.

**What it leaves out.** Rows: a file split reads one **token** (its file), and an
output carries the tokens its split read, which is enough to say that nothing is lost
or counted twice. Memory and spilling (out of memory is a split that fails with an
error), time and the cost model, how many rows a split holds, and the workbench. The
coordinator's policies are left out too: which worker gets a split, how a buffer's
outputs are cut into splits and who owns a partition are **free** in the model, any
choice the rules allow. The code's choice (least loaded first, most bytes held
first) is one of them, so the model checks every policy at once.

**The design it describes** is the code's: one worker per node, so a worker and its
node are one (stopping node `w` stops worker `w`); a worker with `Cores` cores runs
up to `Cores` splits at once; and the coordinator gives a worker at most
`QueueDepth` splits that are not done, across all pipelines (the simulation sets it
to 2 × cores: one running and one next per core). A worker **prefetches** what its
next splits read while others run. Prefetch has no rows in the model, so only its
effect is modeled: a split may have taken a copy of a piece before the piece's node
stopped, and then its read of that piece succeeds instead of failing with lost.
Trace validation checks runs on nodes of 1 and of 2 cores, and its traces say which
reads of a lost piece a prefetch served (see Trace validation, below).

**The plan's shape.** The constants describe a plan the way the coordinator sees
it. Each pipeline has the pipelines it depends on, its source (files, or a buffer:
read whole, one split per partition, or cut freely), the buffers it reads **whole**
(`wholeInputs`: a join's build side, per partition for a shuffle join or all of it
for a broadcast join), and its sink (a buffer, or the result). Each buffer has its
mode (shuffle, broadcast, gather), its partitions, its **partitioning** (buffers that
share one have the same partition owners, so partition `y` of a join's build and
probe sides meets on one worker), its producer and its readers. `Part[t]` is the
partition a token goes to in a shuffle: a fixed function, as the code's hash is.

A buffer may have **`Enough`**: the tokens a `Limit` needs, on the gather the Limit
reads. A scan may have a **runtime filter** (`filtered`): only its effect is modeled,
not its keys. The keys come from a join's build side and rule out the files whose
min and max cannot hold one, so in the model any of the scan's files may be left out,
all of them too.

**The state.** `workerUp` (whether each worker's node is up) and `cluster` (the
coordinator's view: up or gone); each pipeline's status; the splits, each with what
it reads (a file, or outputs), its partition, status, worker and attempt; the
outputs, keyed `(split, partition)`, each available, lost or released, with the
worker holding it, the attempt that made it and its tokens; each buffer's status;
`owners`, the owner worker of each partition of each partitioning; each worker's
queue: the splits it was sent and has not finished, in the order they came, each
waiting or running, with where the outputs it reads were when it was sent (`refs` for
what it reads as a stream, `whole` for the buffers it reads whole) and the copies of
pieces it prefetched from a node that stopped since (`fetched`); the pieces each
worker holds, and the build sides it read whole and keeps as hash
tables (`cache`, as the worker's cache); the coordinator's `inbox` of events; the
`result` (the tokens each result split reported); and the query: running, done or
failed.

**The steps**, each one action as the code takes it:

- `Ready(p)`: the pipelines `p` depends on are done; its splits are made, one per
  file (with a runtime filter, one per file it does not rule out: fewer, or none,
  and then the pipeline is done at once), or any cut of each partition's outputs into
  groups (one group when it reads them whole). Partitions without a live owner get
  one: any worker up. The coordinator makes a pipeline ready in the same step as the
  event that finished what it depends on, so in the model it happens before anything
  else (as an urgent event does).
- `Dispatch(i, w)`: split `i` is pending and not **blocked**, `w` is up, owns the
  split's partition (or the split reads a file), and has room: fewer than `QueueDepth`
  splits queued on it, of all pipelines together. A split is blocked while an output
  it reads is not available, or a buffer it reads whole is not complete: its producer
  is not done, or an output of the partition it reads is not available. That output
  check is a second guard: recovery runs a lost output's producer again in the same
  step, so its producer is not done while the output is missing (`WholeReadsWait`).
  It runs with attempt + 1; `AddSplits` reaches `w` at once, with where the outputs
  it reads (as a stream and whole) are now, and the split waits at the end of `w`'s
  queue. The coordinator dispatches when nothing urgent waits.
- `Move(p, y, w)`: worker `w` is up, has room, and has nothing of `p` to do (none
  queued, none it may get), and partition `y` has splits of `p`, none of which went
  out yet. The partition moves to `w` from its owner, and one of its splits goes to
  `w` at once, as `Coordinator.fill` does right after the move. Which partition moves
  is free; the code takes the last one of the owner with the most waiting.
- `Start(w)`: fewer than `Cores` splits run on worker `w`, and a core starts the
  oldest split in its queue that is not running.
- `Finish(w, j)`: a running split of worker `w` (at place `j` of its queue) ends. Two
  running splits of one worker end in either order. A build side it read whole for an
  earlier split of the same pipeline and partition is in its `cache`, as a hash
  table, until its buffer is released or its node stops; it does not read that build
  side's pieces again. If a piece it reads, as a stream or whole, is on a worker that
  is gone and it has no prefetched copy of it, it sends `SplitFailed` (lost), and may
  keep the hash tables of the build sides it could read (the code fetches stream
  pieces one at a time, so it may have built them before the lost piece); otherwise
  `SplitDone` with its outputs' tokens, by partition (`Part` for a shuffle; a
  broadcast or a gather has one partition). Only the tokens it reads as a stream go
  on: a build side is read, not passed on. `RunFails(w, j)`: the running split fails
  with an error instead (out of memory), when the instance allows errors (`Errors`).
- `Receive(e)`: the coordinator takes an event from its inbox and handles it as
  `Coordinator.on` does. Any event may come first, since the simulation delivers
  events in the order of their simulated time, not the order they were sent. Two
  kinds are **urgent**, handled before anything else happens: a `WorkerGone`, which
  the simulation hands over at once, and a `SplitFailed` with an error, which fails
  the query (until it arrives, the state is the same as with the split's `SplitDone`
  on its way, which the model has anyway; letting other steps happen first would
  only multiply the states). Events of an old attempt, or from a worker that is
  gone, change nothing. A `SplitDone` makes the outputs available and keeps the
  result's tokens. If the pipeline writes to a Limit's gather whose available outputs
  now hold `Enough` tokens, its pending splits never sent are **skipped** (the queued
  ones, and the pending ones sent before, still run). When every split is done or
  skipped the pipeline is done (its buffer sealed, buffers no reader needs released,
  the query done when every pipeline is). A `SplitFailed` with a lost piece puts the
  split back to pending; with an error the query fails.
- `StopNode(n)`: at most `MaxStops` times. The node's worker loses its queue, pieces
  and hash tables, the events it sent that are still in the inbox are lost, and a
  `WorkerGone` is sent. The splits of other workers that read pieces on the node may
  have **prefetched** any of them before the stop: TLC tries every choice
  (`PrefetchChoices`), and a split that did keeps a copy, which its read finds when
  it finishes. A copy of a piece of a released buffer can't exist, since a buffer is
  released only when every reader is done. Handling the `WorkerGone` is recovery, in
  the four parts of `Coordinator.workerGone`: the splits queued on the worker go back
  to pending; the outputs it held are lost; its partitions move to workers up (any of
  them); and `Recover` runs again every done split that made an output that is not
  available (lost, or **released** because its buffer's readers were done) and still
  **needed** (a reader has not started, or a pending or queued split reads it, as a
  stream or whole). A split that runs again needs its own inputs, so `Recover` goes
  on to a fixpoint, through several pipelines back to the scans: a done pipeline with
  a split to run again is running again, and its buffer is filling again. With no
  worker left the query fails. A queued split that reads a lost output needs it, so
  the output's split runs again even when the reader then finds a prefetched copy and
  needs it no more.
- Once the query is done or failed nothing more happens, as the simulation stops
  stepping it.

A split's states:

```mermaid
stateDiagram-v2
  [*] --> pending: pipeline ready (splits made)
  pending --> queued: Dispatch (not blocked, owner or file, room), or Move
  queued --> done: SplitDone (same worker and attempt)
  queued --> pending: WorkerGone (queued there), or SplitFailed lost
  queued --> failed: SplitFailed (an error): the query fails
  done --> pending: Recover (an output it made is lost or released, and still needed)
  pending --> skipped: Enough (a Limit's gather holds enough; never sent)
```

**The properties.** Each is a definition at the end of `KostkaProtocol.tla`:

- `TypeOK`: every variable has the shape it should. It catches a step that writes
  something malformed (a status that does not exist, an output with no worker).
- `NoDuplicateResult`: no result split reports twice, and no token is in the result
  twice. It catches a coordinator that takes a `SplitDone` it should ignore (from an
  old attempt, or a gone worker), or runs a result split again.
- `ExactlyOnce`: when the query is done and its plan has no `Limit`, the result
  holds every token of the scans on its stream path exactly once: the scans whose rows
  reach the result through the buffers read as a stream (a join's probe side, not its
  build side), less the files a runtime filter ruled out. It catches lost data (an
  output lost and never made again, a shuffle output read by no split) and duplicated
  data (an output read twice, or made twice and read both times).
- `EnoughRows`: when the query is done and its plan has a `Limit`, the result holds
  no token twice, only tokens of its scans, and at least `Enough` of them (or all of
  them, when there are fewer). With a Limit some splits are skipped on purpose, so
  `ExactlyOnce` does not apply; this is what must hold instead: the Limit gets enough
  rows to cut from. It catches a gather that skips splits before it holds enough.
- `WholeReadsWait`: a pending split that reads a buffer whole, whose producer is
  done, finds every output of its partition available. It is the reason the output
  check in **blocked** is only a second guard, stated so that TLC checks it.
- `ReadsAvailable`: a split is sent to a worker only when every output it reads, as a
  stream or whole, is available and every buffer it reads whole is complete (its
  producer is done), and it is sent where each output is now: the worker holding it
  and the attempt that made it. So a split that runs reads only outputs of their
  latest attempt, or fails with lost. It is an **action property**: a rule about the
  step that sends a split, not about one state. It catches a dispatch of a blocked
  split, and one that gives a split the old place of an output made again.
- `WholeInputsComplete`: every split a worker was sent that reads a buffer whole was
  given all of the partition it reads: the outputs it was sent hold exactly the
  tokens the buffer's producer sends there. It catches a build side read before it
  is complete (a hash table built from part of it, so the join would miss matches),
  and a split given another partition's outputs.
- `ReleasedNotNeeded`: while the query runs, an output that is not available (lost,
  or released) and that someone still needs is being made again: the split that made
  it is pending or queued. It catches a buffer released while a reader still runs
  (its pieces would be freed under it), and a recovery that stops short (a split run
  again whose input was released, with nothing making that input again).
- `OneOwner`: while the query runs, every partition in use (a split of it is pending
  or queued) has one owner, a worker the coordinator sees up, and its queued splits
  are on that owner. It catches a gone worker's partitions left with it (their splits
  could never run), and a partition run on two workers at once (a partition moved
  after it started, so that each would build its own hash table).
- `QueuesBounded`: no worker ever holds more than `QueueDepth` splits, of all
  pipelines together, in its queue or as the coordinator counts them. It catches a
  dispatch that forgets what is already queued, of any pipeline.
- `CoresBounded`: no worker ever runs more than `Cores` splits at once. It catches a
  worker that starts a split while every core runs one.
- `Terminates`: the query ends: done, unless a split failed with an error (then
  failed), or every node stopped. It is checked with weak fairness of every step but
  a node stopping and a split failing with an error: a step that can happen
  eventually does. It catches a query that gets stuck (a split blocked forever, a
  pipeline never ready) and a piece freed while a split still reads it. TLC also
  reports a **deadlock**: a running query in which no step can happen.

**Instances.** Each `tla/MC<name>.tla` gives the constants (the plan's pipelines and
buffers, and the workers, one per node), and `tla/MC<name>.cfg` sets `Cores`,
`QueueDepth` (2 × `Cores`, as the simulation sets it, unless a comment says why
not), `MaxStops` (how many nodes may stop) and `Errors` (whether a split may fail
with an error), and names the properties to check. The states grow fast with splits,
workers and cores, so the instances come in two **tiers**, as the tests do:

- **local**: small instances, each under 5 minutes on a Raspberry Pi, for a quick
  check while working on the model.
- **full**: larger instances, checked on CI (see Running it, below). A configuration
  is in the full tier when its `.cfg` has the line `\* Tier: full`; one with no Tier
  line is in the local tier.

The local tier, each on 2 workers on 2 nodes with 1 stop:

- `MCScan`: a scan of 3 files into a gather, then the result pipeline reading it,
  with 1 core and `QueueDepth` 2.
- `MCScanErrors`: the same plan with errors and no stop. An error can come at any
  step, so with stops too it would triple the states; the two are checked apart.
- `MCShuffleJoin`: a shuffle join, as in `SELECT count(*) FROM a JOIN b ON a.k =
  b.k`. The build scan (one file) and the probe scan (two files, one per partition)
  shuffle into 2 partitions that share a partitioning; the join reads the probe side
  as a stream and the build side whole, per partition, and writes to a gather that
  the result pipeline reads whole. 1 core. It is where a partition moves, a split
  fails with lost, a done pipeline runs again, and a released output is needed again
  (the join runs again after its buffers were released, so the scans run again too).
- `MCShuffleJoinLive`: the same shuffle join with two build files and one probe file,
  all in partition 0. The join's split reads two outputs of the build side whole, so
  a split sent only part of it breaks `WholeInputsComplete`. Small enough to check
  `Terminates` too.
- `MCBroadcast`: a broadcast join: every split of the probe scan reads the build
  side's broadcast buffer whole, so the probe scan waits for the build scan. The
  build side has two files, so the buffer read whole has two outputs. The probe scan
  has a runtime filter, which may rule out its one file: then it is done with no
  split, and the result pipeline reads an empty buffer.
- `MCLimit`: a Limit, as in `SELECT * FROM t LIMIT 2`: a scan of 3 files into the
  Limit's gather with `Enough` 2, then the result pipeline reading it whole. Once the
  gather holds 2 tokens the scan's pending splits never sent are skipped; a node may
  stop before the skip or after it, and then a split recovery put back still runs.
- `MCTwoCores`: `MCShuffleJoin` with one probe file, on workers of **2 cores** with
  `QueueDepth` 4: a worker runs two splits at once (a build and a probe split, or
  the join's and a scan's run again), and they end in either order.

`Terminates` is a **liveness** property: TLC checks it on the graph of every state
and step, which takes several times as long as the safety properties. So
`MCShuffleJoin` (two partitions in use) checks the safety properties only on the
Pi; every other local instance checks every property, and `MCShuffleJoinCores` checks
`Terminates` on the same plan on CI.

The full tier, each checking every property, `Terminates` too:

- `MCShuffleJoinCores`: `MCShuffleJoin` (both probe files) on workers of 2 cores,
  `QueueDepth` 4, 1 stop: the scans' splits run side by side on one worker, and the
  join's two partitions may run at once on one worker.
- `MCTwoStops`: `MCBroadcast`'s plan on 3 workers on 3 nodes, and 2 of them may
  stop: a second stop may come while the first one's recovery runs.
- `MCJoinLimit`: a shuffle join and a Limit in one plan, as in
  `SELECT * FROM (SELECT * FROM a LIMIT 1) x JOIN b ON x.k = b.k`: a scan of 2 files
  into the Limit's gather with `Enough` 1, the Limit shuffling what it keeps into the
  join's probe side, a build scan of 1 file shuffled into the build side, and the
  join as the result pipeline. 2 workers, 1 stop.

On CI, over two runs, they took 2 to 3.5 minutes (`MCShuffleJoinCores`, 196,665
states), about 1 minute (`MCTwoStops`, 182,858) and 4 to 5.5 minutes
(`MCJoinLimit`, 121,637), well within the budget below. Runners differ in speed, so
expect times in these ranges, not one number.

**Running it.** `npm run tla` checks every configuration of the local tier, then the
traces (below); `npm run tla -- --full` checks those of both tiers, then the traces;
`npm run tla -- MCScan` checks one configuration, of either tier, and
`npm run tla -- --traces` only the traces. It needs Java 17 or newer on `PATH`
(Temurin from https://adoptium.net), and downloads a pinned `tla2tools.jar` into
`.cache/tla/` once, checking its SHA-256 (it refuses a jar that does not match: delete
it, and it is downloaded again). For each configuration it prints the distinct states
and the time. On a failure it stops and prints TLC's output: the property violated and
a counterexample, the states step by step from the start. TLC's output of each
configuration is also in `.cache/tla/<name>.out`, written as it runs. `npm test` does
not need Java.

**On CI**, every configuration of both tiers is a job of its own (`tla (MCScan)`,
...), and so are the traces (`tla (--traces)`) and the mutations
(`tla (--mutations)`): they run side by side, so the model checks take about as long
as the slowest of them, and a failure in any blocks the deploy. `tools/ci.ts` makes
the list from the `tla/MC*.cfg` files, so a new configuration is checked on CI with
no other change. Each job prints its peak memory and time after the check (GNU
`time`); a check that runs past its limit is stopped, and the job prints the end of
TLC's output, with its progress so far.

**TLC on a GitHub runner** (`ubuntu-latest`: 4 cores, 16 GB of memory), measured on
larger instances made for it (CI run 47213659397):

- **Safety properties only:** about 300,000 to 350,000 distinct states a minute, the
  same from the first minute to the thirtieth (a shuffle join on 3 workers on 3
  nodes with 2 stops found 11 million states in 30 minutes, and was not done). A
  run of a few hundred thousand states takes under a minute.
- **With a liveness property (`Terminates`):** the search itself is as fast, but
  TLC checks the property on the whole graph of states, at the end and every few
  minutes on the way, and that takes longer the larger the graph. End to end, about
  70,000 distinct states a minute: `MCShuffleJoin` with a fourth file found 342,709
  states, in 49 s with the safety properties and in 5 min 7 s with `Terminates` too.
- **Memory:** a check's peak memory was 1.6 to 2.6 GB for 100,000 to 350,000 states
  (Java takes a heap of a quarter of the machine's memory, 4 GB, and TLC keeps the
  states it has yet to explore on disk); the runs of 7 and 11 million states ran for
  30 minutes without running out.
- About 20 s of each job go to starting it and installing Java, before TLC starts.

So **CI's budget for one configuration of the full tier is 15 minutes**: a task's
push then gets its answer within about a quarter of an hour, whatever the model
checks. That is about 4 million distinct states with the safety properties only, and
about 500,000 with `Terminates` (keep a liveness instance at a few hundred thousand
states, since its last check grows faster than its states). A check is stopped at 30
minutes, twice the budget: then the job fails and prints TLC's progress. A
configuration of the full tier says in its comment how long it took on CI.

**Known bugs.** The model follows the code as it is. When TLC finds a real bug (a
behaviour the code can take that breaks a property), it is recorded and not fixed in
the same change: `tla/KNOWN.md` says what happens step by step and which code it
concerns, and `KNOWN` in `tools/tla.mjs` lists the property and the configuration.
`npm run tla` then passes and prints the known bug when TLC reports exactly that
violation, and fails when the violation is gone (a fix removes the entry) or another
property breaks.

There is none now. The one TLC found, in `MCLimit`, is fixed: a node stopped after
a scan's split was done, so `recover` put the split back to pending to make its lost
output again; then the Limit's gather held enough and **skipped** that split with the
others pending. Its output was never made again, and the Limit's reader was blocked
forever (`ReleasedNotNeeded` was violated, and the query was stuck). Now the gather
skips only the pending splits never sent, and the mutation `SkipSentBefore` brings
the old rule back.

**Mutations.** A property that holds may also be one that can never fail: it checks
the wrong thing, or no configuration reaches the case it is for. So each property
has a **mutation** in `tla/mutations/`: a copy of the model with one rule broken,
which TLC must catch with that property. `npm run tla -- --mutations` runs them all
(`npm run tla -- --mutations OldAttempt` runs one) and passes only when each breaks
the property it names, and no other; it names each one that does not. They are:

| Mutation | The rule broken | Caught by |
|---|---|---|
| `OldAttempt` | the coordinator takes a `SplitDone` from an old attempt | `NoDuplicateResult` |
| `DispatchBlocked` | a blocked split is dispatched | `ReadsAvailable` |
| `ReleaseEarly` | a buffer is released while a reader still needs it | `ReleasedNotNeeded` |
| `NoRecover` | `Recover` is skipped when a worker is gone | `Terminates` |
| `QueueTooDeep` | a worker gets `QueueDepth + 1` splits, of all pipelines together | `QueuesBounded` |
| `QueuePerPipeline` | a worker's splits are counted per pipeline, as the code did before the limit covered every pipeline (on `MCShuffleJoin`, whose two scans run at once) | `QueuesBounded` |
| `StartTooMany` | a worker of 2 cores starts a third split while two run | `CoresBounded` |
| `OwnersStay` | a gone worker's partitions never move | `OneOwner` |
| `DoneTooSoon` | a pipeline is done while a split of it is still queued | `ExactlyOnce` |
| `EnoughTooSoon` | a `Limit`'s gather skips splits one token too soon | `EnoughRows` |
| `SkipSentBefore` | a `Limit`'s gather skips a split recovery put back (the fixed bug) | `ReleasedNotNeeded` |
| `WholeOtherPartition` | a split reading a build side whole gets every partition's outputs | `WholeInputsComplete` |

A mutation is two files. `<Name>.tla` extends an instance (`EXTENDS MCScan`) and
defines the broken step under a new name, a copy of the model's with the changed line
marked `\* was: ...`; its header says what is broken and what must catch it.
`<Name>.cfg` is the instance's configuration plus one line that swaps the model's
definition for the broken one (`Dispatch <- QueueTooDeepDispatch`; TLC lets a
configuration replace any definition this way), and a comment line
`\* Expect: <property>`. To add one, copy a mutation, pick an instance where the
broken rule is reached and where nothing else breaks first (TLC stops at the first
violation; a known bug would hide it), and run it. When another property breaks
first because it is a shorter path to the same bug, leave that property out of the
`.cfg`, or change the instance, and say why in a comment. A
mutation's step is a copy: when a step of `KostkaProtocol.tla` changes, change the
mutations' copies of it (`Dispatch`, `Start`, `HandleGone`, `AcceptDone`, `StopNode`,
`Receive`, `SkipForEnough`) the same way, or a copy drifts from the model and still
passes `--mutations`.

`OldAttempt` changes two steps: in the model, as in `sim.ts`, a stopped node's
events are lost with it, and no other step sends a split again while its
`SplitDone` is on its way, so no old attempt's event ever reaches the coordinator.
The mutation keeps those events in flight, as a real network may, and drops the
coordinator's two checks (the worker is up, and the event is from the current
attempt), since either one alone drops a late event. With only the first change,
every safety property holds. Its instance has `QueueDepth` 6, one per split the plan
can have: the forgotten split and the result's splits count against one limit, and
with less `QueuesBounded` breaks first. `npm run tla -- --mutations` takes 10 to 12
minutes on a Raspberry Pi 4 (about half of it `OldAttempt`), and under a minute on
CI, in the `tla (--mutations)` job.

**The trace of a run** (`engines/kostka/trace.ts`). The model checks the design; a
**trace** ties it to the code. `exportTrace(execution)` returns a run of kostka's
engine in the model's terms, as plain data (it survives `JSON.stringify`): the
plan's shape (the workers and the node each is on, the pipelines, the buffers, the
cores of a node and the queue depth, as the model's constants); the **file tokens**,
one per file split a scan made, named by its split (`f3` for split 3), so a file a
runtime filter ruled out has no token and is named among the scan's skipped files;
and one **record** per step of the history, in order. A record holds the step's
commands and events as values (`AddSplits`, `ReleaseBuffer`, `SplitDone`,
`SplitFailed`, `WorkerGone`, without rows, metrics, filter keys or piece sizes), the
events lost with a stopped node, the node that stopped just before the step, the
splits made at the step with what each reads, and the partition owners right after
it. A stop's record also holds its **copies**: the outputs on the stopped node that
a queued split of another worker had a copy of, prefetched before the stop (every
piece of the output that it reads, read before the node stopped). A copy the worker
dropped later, to make room, counts only if its split did not fail for a lost piece:
the split read it before it was dropped. `sim.ts` keeps each step's messages as
values for it, beside their text, and at a stop the copies each worker held then
(`WorkerNode.copiesOf`); it asserts that every event the coordinator takes makes a
step, so no event is missing from a trace. The coordinator and the workers know
nothing of traces.

**Trace validation** (`tla/KostkaTrace.tla`, `tools/tla-traces.ts`). TLC checks that
real runs are behaviours of the model: that the model, making the choices the code
made, can take every step the code took. `npm run tla -- --traces` runs the 3 queries
of the recovery test (a shuffle join with aggregates, a broadcast join with a
`Limit`, a count) on nodes of 1 core, and 2 queries on 2 nodes of 2 cores (the
shuffle join with no IO cost, so that a prefetch is done before the next thing
happens, and a scan with a `Limit` whose gather stops at enough rows), each with no
stop and with a node stopped after every third step (one run per stop), and the
runtime filter query; all with one worker per node, as the model has, and `Cores`
set to the nodes' cores. It first checks that the runs show what they are for (each
query with stops has a run with a stopped node, some split ran again, a worker ran
2 splits at once, and a stop came after a queued split had prefetched a piece on the
stopped node), and fails if they do not.

Each record of a run's trace becomes one or more steps of the model: a split a
worker ran is a `Start` at its record and a `Finish` right before the record that
takes its event (or before the stop that loses it), so the splits a worker runs at
once on its cores run at once in the model too (the loop delivers an event before it
starts a unit at the same time, so a core is free in the model when it is in the
code); a node stopped is a `StopNode`, a pipeline
made ready is a `Ready` with the splits the code made (numbered from 1: split `s` of
the code is `s + 1` in the model), and any other decision of the coordinator is a
`Receive` of the event it handled, then a `Dispatch` (or a `Move`) per split its
`AddSplits` sent. A pipeline done and the query done are checks of the model's
state. Each step is the model's own action, with the record's choices put in,
followed by a check that it did what the code did: the split is queued on that
worker with that attempt, the pieces it reads are where the code said, the worker
sent a `SplitDone` (or a `SplitFailed` for a lost piece), the events a stopped node
lost are the ones the code lost, and after the record's last step the partition
owners are the code's. The runner writes the steps, with the plan as the model's
constants, into `.cache/tla/traces/Trace_<query>_<n>.tla` (a few runs per module,
since TLC's parser needs memory for every value written out), and TLC follows each
trace one step at a time. It also checks the properties that do not depend on tokens
(`OneOwner`, `QueuesBounded`, `CoresBounded`, `ReleasedNotNeeded`,
`WholeReadsWait`) on every state of a trace.

A thing the model needed to follow the code, found by the traces: a worker keeps the
hash table of a build side it read (`cache`), so a later split of the same partition
does not read the build side's pieces again, and does not fail when their worker is
gone.
In a trace, which partitions a split writes come from the code (`TraceOuts` replaces
`Outs`): a file's rows go to several partitions, and which ones depends on the rows.
So a trace's tokens say nothing of the data, and the properties about tokens are
checked on the instances only. In the same way, the partition owners a step gives
come from the record (`TraceOwnerChoices` replaces `OwnerChoices`): the model could
give 8 partitions to 4 workers in 65,536 ways, too many to try at each step. And
what the splits of other workers prefetched from a node before it stopped comes from
the stop's copies (`TracePrefetchChoices` replaces `PrefetchChoices`): a split a core
runs read all its pieces already (in the code it ran before the stop), and a queued
split has a copy of an output when the record says so. A copy the model says no
queued split could have taken rejects the trace at the stop. Whether a Limit's
gather holds enough comes from the record too (`TraceHoldsEnough` replaces
`HoldsEnough`): the `SplitDone` taken at a step of kind `enough` makes it hold
enough. The code counts rows, which the model leaves out, so a trace checks what the
coordinator did once it had enough (no split never sent stays pending, and none is
sent), not when it had enough.

**Reading a rejected trace.** TLC prints `<<"took", tr, l>>` for each step it takes
and `<<"accepted", tr>>` when it took them all. When no action of the model can take
a step, the trace stops there: it is rejected at the step after the last one taken.
To say why, the runner checks the trace again up to that step, with the step marked
`diagnose`: TLC does not take it, but prints what the model has then. The runner
prints the run (the query and its stop), the record's index and its text from the
history, the model's step it expected (`Dispatch or Move: split 24 (the code's 23),
attempt 1, to W1`), and what the model had (the split's status and whether it is
blocked, the worker's queue, the events in the inbox). To read it, run the same
query with the same stop in the workbench and find the record in the history: its
step number is the record's index. Then ask which side is wrong. If the code did
something the protocol forbids (sent a blocked split, took an event of an old
attempt), it is a bug in the code: it is recorded in `tla/KNOWN.md` and in
`KNOWN_TRACES` in `tools/tla.mjs` (by query, stop and the record it is rejected at),
and the run then passes only while the model rejects it at that record. The same
holds while the model is ahead of the code: a run the model rejects because the code
does not follow the new design yet is listed there too, with the task that removes
it. If the code did something right that the model does not allow, the model is
missing a part of the protocol, and the model changes.

**Bad traces.** `tla/bad-traces/` holds runs edited into ones the model must reject,
to show that trace validation can fail. `dispatch-lost.ts` puts in an `AddSplits` of
a pending split while an output it reads is lost (before the record that makes it
again), with each piece where it was before it was lost, to a worker that owns the
split's partition and has room. Only the rule that a blocked split is not sent
refuses it: with `~Blocked` taken out of the model, TLC takes the step.
`old-attempt.ts` puts in a copy of a split's first `SplitDone` after the split was
sent again; it is rejected because that event is no longer in the inbox.
`third-split.ts` moves the record of a split a worker of 2 cores ran to before the
record that takes the event of one of the 2 splits it was running then: the worker
starts a third split while both its cores run one. Only the rule that a core is free
(`Start`: fewer than `Cores` of its splits run) refuses it; with that rule taken out,
the invariant `CoresBounded` fails at once. `npm run tla -- --traces` passes only
when each is rejected at the record it names.

**Changing the protocol** (`engines/kostka/protocol.ts`, the coordinator or the
workers) changes the model in the same change, and `npm run tla` passes.

## Spark-style engine (`engines/spark/`)

Most people who learn about distributed query engines meet Spark first. This engine
runs the same optimized plan the way Spark does: a plan cut into **stages** at every
shuffle, each stage run as **tasks**, one per partition, in the **task slots** of
executors placed on the nodes. It shares nothing with kostka's engine
but the shared layers: the two never import each other. Comparing them on the same
query and cluster shows what each design costs: stage barriers against pipelines,
shuffle files on disk against output buffers in memory, a broadcast threshold in
bytes against kostka's rule, task retries and stage resubmission against kostka's
recovery from lineage.

### Planning (`physical/planner.ts`)

The planner maps each logical node to Spark's operators (`physical/operators/`), and
adds an **Exchange** wherever a child's partitioning is not what its parent needs, as
Spark's EnsureRequirements does:

```
Scan              FileScan (one partition per data file; one empty one with no files)
Filter, Project   Filter, Project
Aggregate         HashAggregate(partial) → Exchange hashpartitioning(keys, n)
                  → HashAggregate(final); SinglePartition without keys
Join, equi-keys   BroadcastExchange (the right side) + BroadcastHashJoin when the build
                  side's estimated bytes ≤ broadcastThreshold; else a hash Exchange and
                  a Sort on both sides → SortMergeJoin
Join, no keys     BroadcastExchange (the right side) + BroadcastNestedLoopJoin
Sort              Exchange SinglePartition → Sort
TopN              TakeOrderedAndProject(partial) → Exchange SinglePartition
                  → TakeOrderedAndProject(final)
Limit             LocalLimit → Exchange SinglePartition → GlobalLimit
```

An operator that needs one partition gets no Exchange if its child is one already (a
Limit above a Sort). The **estimated build bytes** are the optimizer's row estimate
times the row width of its columns (`core/rows.ts`, `fieldsBytes`: 8 bytes a number,
1 a bool, 16 a string, plus the row overhead). The right side is the build side, and a
left join keeps the left side's unmatched rows, so the right side can always be
broadcast. Operators pull batches from their children (Spark's iterator model);
the ones between two exchanges run in one task, batch by batch: Spark's whole-stage
code generation would compile them into one function, a **WholeStageCodegen** box.
Nothing is generated; the name says what Spark would do.

Settings (a query's `settings`): `broadcastThreshold` (bytes, default 32768, like
Spark's autoBroadcastJoinThreshold of 10 MB scaled to kostka's small nodes; -1: never
broadcast), `shufflePartitions` (`"auto"`, 2 per task slot in the cluster: executors ×
slots per executor × 2, or a number), `maxTaskFailures` (default 4), and where the
executors are: `executorsPerNode` (1 to 8, default 1) and `slotsPerExecutor` (1 to 64,
default `"auto"`: the node's cores), below. The engine checks them when the query
starts, and a value out of range fails with an error that gives the range. The
cluster settings are shared (`ClusterConfig`).

### Jobs, stages and tasks (`physical/stages.ts`)

- A **job** runs one action. The query's result is one job; each BroadcastExchange is
  a job of its own, run before the jobs that read it (independent ones side by side).
- A job is cut into **stages** at each Exchange. A **ShuffleMapStage** ends in one:
  each of its tasks writes one **shuffle file**, its rows grouped by reduce partition
  with an index of where each partition starts (Spark's sort-based shuffle). A
  **ResultStage** ends at the job's output: its tasks send their rows to the driver.
- A stage has one **task** per partition: one per file in a scan stage,
  `shufflePartitions` in one that reads a hash Exchange, one in one that reads a
  SinglePartition one.
- A stage starts only when every parent stage is done: stages are **barriers**, and no
  data flows between them while a parent runs.

### The driver and the executors

The **driver** (`driver/`, domain) reads no rows but the result's and the broadcasts':
- **DAGScheduler**: starts jobs once the broadcasts they read are made, submits a stage
  when its parents' shuffle output is available, records results, frees shuffles and
  broadcasts no stage reads any more, and recovers (below). Its steps are named like
  Spark's listener events.
- **TaskScheduler**: each stage attempt is a task set. It gives tasks to free slots,
  first in first out by job and stage, each to the executor with the most free slots
  (no data locality), and runs a failed task again, up to `maxTaskFailures` attempts.
- **MapOutputTracker**: where each map task's shuffle file is (the executor that
  wrote it and that executor's node, block, bytes per reduce partition). Reduce tasks
  are launched with these locations. When an executor is gone, the files it wrote
  are lost.

**Placement.** Each node runs `executorsPerNode` executors, numbered in turn across
the nodes: executor *e* is on node `e % nodes` (on 2 nodes with 2 per node, executors
0 and 2 on node 0, 1 and 3 on node 1). Each executor has `slotsPerExecutor` task
slots, by default as many as the node has cores (Spark's spark.executor.cores, with
spark.task.cpus = 1). So 2 nodes of 2 cores with `executorsPerNode: 2` and
`slotsPerExecutor: 3` have 4 executors of 3 slots: 12 slots, and 24 shuffle
partitions by default. The executors on a node share its cores, network, disk and
memory:

- **memory shares**: an executor may hold the node's memory divided by the executors
  on it (`node memory / executorsPerNode`), and each of its running tasks that share
  divided by its slots. A node of 4 MB with 2 executors of 4 slots gives each
  executor 2 MB and each task 0.5 MB.
- **more slots than cores** is allowed: a task waits for a core only for its CPU work,
  so with 6 slots on 2 cores at most 2 tasks compute at once, and the others wait for
  a core (`wait:cpu`) or read meanwhile.
- **a node stopped** takes every executor on it: the driver gets one `ExecutorLost`
  for each.

An **executor** (`executor/`, domain), on one node:
- **task slots**: `slotsPerExecutor` of them. Each slot is a thread of the node, so a
  node's tasks run side by side; a task waits for one of the node's cores, its
  network or its disk only while another task uses it.
- **block manager**: its shuffle files (on its node's disk) and the broadcasts it has
  fetched (in its memory). A broadcast is fetched from the driver once per executor and
  built into one hash table, which every task there shares.
- **memory**: the executor's memory manager (`executor/memory.ts`) holds its tasks'
  state and its broadcasts within its share of the node's memory (`node memory /
  executorsPerNode`), and writes shuffle files and spilled runs straight to the
  node's disk, on the node's memory and disk accounts (`NodeAccount`, an interface it
  defines). Nothing it holds in memory can spill, so state that doesn't fit fails the
  task with OutOfMemoryError, and a file that doesn't fit on the disk with the disk's
  OutOfDiskError. Each running task may hold a fixed share, the executor's memory
  divided by its slots; the error's advice says to use fewer executors per node or
  fewer slots per executor, or to give the nodes more memory. A Sort that outgrows it spills sorted runs to the local disk
  and merges them; a HashAggregate that does not fit fails the task with
  OutOfMemoryError.

Commands (driver → executor) and events (→ driver), `protocol.ts`:

| message | |
|---|---|
| `LaunchTask` | stage, attempt, partition, task attempt, slot; where its shuffle input is (the MapOutputTracker's locations); the broadcasts it reads |
| `RemoveShuffle`, `RemoveBroadcast` | free the files or the copy: no stage left reads them |
| `TaskFinished` | a map task's **MapStatus** (its shuffle file), or a result task's rows; metrics |
| `TaskFailed` | an error, or **FetchFailed**: a shuffle file it read is gone |
| `ExecutorLost` | from the infrastructure: an executor is gone with its node, with its running tasks and its shuffle files; one for each executor on the node |

### Recovery

- **A node is gone**, and every executor on it: their running tasks run again on
  other executors; this does not count toward `maxTaskFailures`. Their shuffle files
  are lost, and the driver
  unregisters them. A stage submitted later sees its parent's missing outputs and
  resubmits the parent first; a task of a stage already running fails with
  **FetchFailed**, that stage attempt fails, the parent is resubmitted
  (**StageResubmitted**, attempt 1) for its missing partitions only, and the failed
  stage runs again after it. A stage is tried at most 4 times.
- **No executor left**: the query fails: "every node is gone: no executor can run
  stage N".
- **A task fails `maxTaskFailures` times** (out of memory, out of disk): the query
  fails with Spark's message, naming the task (stage, partition, attempt) and its
  error, which says what to do.

### Time and the cluster (`sim.ts`)

`sim.ts` places the executors on the nodes, starts a thread of the node for each
slot, turns the driver's commands into tasks on its slots' threads, and a stopped
node into an ExecutorLost for each executor on it. A task is a unit on its slot's
thread: CPU from the shared cost model (or measured), reading Parquet from storage,
writing and reading shuffle files and spilled runs on the node's disk (the spill write
and spill read segments), and fetching a shuffle file from another node, or a
broadcast from the driver, over the network. A shuffle file another executor on the
same node wrote is read from the disk, with no network.

Its kinds of step: `SQLExecutionStart`, `JobStart`, `StageSubmitted`, `TaskStart` (a
LaunchTask), `TaskRan` (an executor ran a task: `Session.next` stops at these),
`TaskEnd` (the driver handles its TaskFinished or TaskFailed), `StageCompleted`,
`JobEnd`, `ExecutorLost`, `FetchFailed`, `StageResubmitted`, `SQLExecutionEnd` and
`SQLExecutionFailed`. Its state has the Spark plan's operators (with the stage each
belongs to and the rows it gave out), the join choices, jobs, stages (attempts, tasks,
bytes), tasks (each with its executor, slot and node), the shuffles' map outputs,
each executor's node, slots (and their threads), memory share, shuffle files and
broadcasts, and in `settings` the placement: `executors`, `slots_per_executor`,
`executor_memory` (an executor's share) and `memory_share` (a task's).

## API (`api/`)

- **CompiledQuery** (`query.ts`): SQL → logical (analyzer) → optimized (rules, with
  the trace and timings) → an Execution on its engine. `phases` records the real
  time of parse, analyze, optimize and the engine's planning ("physical").
  Options: `rules`, `engine` (by name), `settings` (the engine's own; `planner` is
  another name for them), `cluster` (`nodes` and the rest of the cluster's
  settings). The optimized plan is immutable: every `start()` builds the cluster,
  then plans and runs it afresh.
- **Database** (`database.ts`), on any `SqlDb` and `FileStore`, with the engines it is
  given: tables (`listTables`, `describe`, `files`, `history`, `createTable`, `dropTable`,
  `writer`, `append`, `replace`, `revert`, the `file_rows` setting), loaders
  (`inferCsv`, `importCsv`, `defaultGenerators`, `generate`, `loadSample`,
  `loadTpcds`, `loadSsb`, `loadTaxi`) and queries (`compile`, `query` → `{columns, rows}`).
- `openDatabase(folder?)` (`src/node.ts`): the catalog in `node:sqlite`, data files in
  the folder (in memory without one), and every engine.

## Extending kostka (`extend/`)

An **extension** is a TypeScript module whose default export is `install(kostka)`.
`kostka` is the **extension API**: one frozen object through which the extension
registers what it adds: scalar functions, optimizer rules and join strategies. A
function:

```ts
export default function install(kostka: Kostka): void {
  kostka.functions.register({
    name: "twice", category: "math", doc: "x times two",
    signature: "twice(x int) → int",
    resolve: kostka.functions.overloads([
      { args: ["int"], returns: "int", impl: (x) => (x as number) * 2 },
    ]),
  });
}
```

A rule, which runs when a query is compiled, just before `file_pruning` (so after
`filter_pushdown` has moved the filters down to the scans):

```ts
export default function install(kostka: Kostka): void {
  const { Filter, Scan, filter, rewritePlan } = kostka.plan;
  const { Literal, and, conjuncts, literal } = kostka.expr;
  kostka.rules.register({
    name: "add_true", doc: "Adds a TRUE conjunct to a filter on a scan.",
    apply: (plan) => rewritePlan(plan, (node) =>
      node instanceof Filter && node.child instanceof Scan
        && !conjuncts(node.condition).some((c) => c instanceof Literal)
        ? filter(node.child, and(node.condition, literal(true, "bool")))
        : null),
  }, { before: "file_pruning" });
}
```

A join strategy, which kostka's engine uses for a join with no equality keys (here
one whose probe gives every row, so it changes nothing but the plan; a real one
builds an index, as the range join tutorial does):

```ts
export default function install(kostka: Kostka): void {
  kostka.joins.register({
    name: "every_row", doc: "Gives every build row as a candidate.",
    plan: (join) => (join.how === "inner" ? {} : null),
    build: (rows) => rows.length,
    probe: (n) => Array.from({ length: n }, (_, i) => i),
  });
}
```

`installExtension(source, name)` (`extension.ts`) loads the source, runs its
`install` and returns an `Extension`. Its functions then work in queries on every
engine, its rules run when a query is compiled for any engine, its join strategies
are asked by kostka's planner, and `uninstall()` removes them. The registries are the
process's own, so an extension installed in a process is seen by every Database in
it.

- **The API** (`api.ts`): `createApi(scope)` builds the `kostka` object for one
  install: `functions` (`register`, `overloads`, `strict`, `lookup`),
  `rules.register(rule, { before })`, `joins.register(strategy)`, `expr`
  (`ColumnRef`, `Literal`, `Call`, `Cast`, `isCall`, `conjuncts`, `and`, `call`,
  `literal`), `plan` (`Filter`, `Scan`, `Join`, `filter`, `rewritePlan`, `explain`),
  `errors.ExecutionError`, `time` (`SECOND_US`, `MINUTE_US`, `HOUR_US`, `DAY_US`),
  and `docs`, the list of every member with its signature and doc. A test checks that
  the members and the docs agree; `API_TYPES` describes the types they take
  (`ScalarFunction`, `Rule`, `JoinStrategy`, `JoinInfo`, `Expr`, `PlanNode` and
  others) for the reference. The object is frozen all the way down, and `lookup`
  gives a frozen copy of a function, so an extension can't change a built-in or what
  another extension sees. The domain's own classes are shared as they are, so
  `instanceof` works: `errors.ExecutionError`, and the expression and plan node
  classes. Their objects are immutable by contract, not frozen (a `Scan` holds the
  catalog's objects). The builders check what they are given: `expr.call(name, args)`
  binds a function or operator by name as the analyzer does, and arguments of the
  wrong types are an `ExtensionError` naming the call; `expr.literal(value, type)`
  checks the value against the type; `plan.filter(child, condition)` takes a boolean
  condition on the child's columns.
- **The scope** (`ExtensionScope`, `extension.ts`) records what one install
  registered. Its `register` checks the function's fields (the code's types are
  gone once loaded), and refuses a name that exists, built in or from another
  extension, with an `ExtensionError`. It wraps the function's evaluator: a
  `KostkaError` (an `ExecutionError` for a bad value) passes through, and anything
  else stops the query with an `ExtensionError` that names the function and the
  extension's line: "twice (extension ext, line 7) failed: Cannot read properties
  of null". A value that is not of the function's type is refused the same way.
  Its `registerRule` checks a rule's fields (`name` in the form of a function's
  name, `doc`, `apply`) and refuses a name that is a rule already, and a `before`
  that is not a built-in rule (the error lists them). It wraps `apply`: a
  `KostkaError` passes through, anything else is an `ExtensionError` naming the
  rule and the line, and so is each break of the Rule contract: a result that is
  not `{ plan, changed }` with a plan node, a plan with other output columns (ids,
  names, order) than the one it was given, or a change to the plan it was given
  (its `explain` differs after `apply`). The wrapped rule carries the extension's
  name, so `optimize` reports a rule that never stops changing the plan as an
  `ExtensionError` too ("return changed: false when there is nothing left to
  do"). Its `registerJoinStrategy` checks a strategy's fields (`name`, `doc`,
  `plan`, `build`, `probe`) and refuses a name that is a join strategy already. It
  wraps the three methods, and the iterator `probe` returns, the same way: a
  `KostkaError` passes through, anything else is an `ExtensionError` naming the
  strategy and the line ("probe of join strategy r (extension ext, line 9) failed:
  …"), and so is a `probe` that returns no iterable or gives a value that is not a
  number. They get frozen copies of the join's columns, the build rows and the probe
  row, so a strategy can't change the engine's rows. The engine checks the rest (the
  plan is JSON data; each candidate is in range, given once, at most n). If
  `install` throws (or its promise rejects), the scope removes what it had
  registered, and the error names the line. After `install` returns, nothing more
  can be registered. Removing a name the scope did not register, or closing a scope
  twice (uninstalling twice), is a bug: an assertion.
- **The loader** (`load.ts`) strips the types with sucrase (`transforms:
  ["typescript"]`, which keeps every line where it was) and imports the result
  from a `data:text/javascript` URL, the same in Node and in the browser. The
  module is given a file name of its own (`//# sourceURL`), so a stack trace names
  the line of the extension's source. Source over 64 KB is refused before it is
  loaded, and a syntax error is an `ExtensionError` with its line and column.

In the onion, `extend/` is an outer ring, not a domain of its own. The extension
points belong to the modules they extend (`register` and `unregister` are the
function registry's, in `core/functions/`; `registerRule` and `unregisterRule` the
rule registry's, in `sql/optimizer/rules.ts`; `registerJoinStrategy` and
`unregisterJoinStrategy` kostka's, in `engines/kostka/physical/join-strategy.ts`):
the API and the scope only gather them into one object and record what an install
added, and the loader is infrastructure, which real IO could replace. `extend/` may
import `core/`, `sql/` (the plan and the optimizer's rules), `api/`, the catalog's
`SqlDb` interface (for the checks' reference SQLite), and kostka's public module,
`engines/kostka/engine.ts`, which re-exports the join strategy registry (the hook is
kostka's own, so the API names kostka's engine, but never its files). The domain
never imports it: only the UI and the tests do (`test/architecture.test.ts` checks
all of this). Nothing sandboxes an extension: it runs with the rights of the code
that installed it, and one that reads the clock or `Math.random()` makes runs differ.

### Tutorials and checks

A **tutorial** walks a reader through writing an extension, step by step. It is
data in the repository: a folder under `extend/tutorials/` (listed in
`tutorials/index.ts`) with

- `tutorial.ts`: the `Tutorial` (`extend/tutorial.ts`): its steps, each with a
  title, instructions, the API members it uses, its checks, the file of its
  reference solution, and an example query over the NYC taxi tables that uses what
  the step built (the Learn tab's "Try it in a query" opens it); the tables the
  checks query; and the tutorial's example tables (`exampleTables`, in the same
  shape), which the examples query besides the taxi tables;
- `starter.ts`: the code the reader starts from;
- `solution-1.ts`, `solution-2.ts`, …, `solution.ts`: the reference solution as it
  is after each step (`solution.ts` after the last one). A later step may change
  code an earlier one wrote, so each step has a file of its own;
- `checks.ts`: the checks, and the tables' rows.

The starter and the solutions are source text for the loader, not modules any
bundle imports. The tests read them from disk, and `npm run build` copies them to
`docs/tutorials/<id>/` for the workbench to fetch. They are type checked like the
rest: `tsconfig.json` maps `"kostka"` (the `import type { Kostka }` the reader
writes) to `extend/api.ts`, which also exports the types an extension names
(`Expr`, `ColumnRef`, `PlanNode`, `Value`, `DataType`, `JoinStrategy`,
`JoinInfo`), and leaves out `starter.ts`, which is unfinished on purpose.

The reader's code is one file that carries over from step to step. A step may add
starter code of its own, such as a stub of the function the step is about:
`addStepStarter` puts it in place of the marker line `// @step <n>`, or at the end
when the reader deleted the marker, and never over the reader's code.

A **check** (`checks.ts`) has a name, which says what it shows, and a
`run(ctx)` that throws a `CheckFailure` when the code is wrong. Its `CheckContext`
has a fresh Database with the tutorial's tables and the code installed, `query(sql,
engine?)`, and a reference SQLite with the same tables, for the expected answer
of a query (timestamps are microseconds there, in integer columns, so `/` rounds
toward zero as kostka's does). A failure says what was run, what was expected and
what came back; `expectRows` shows at most 10 of the rows that differ, and every
message is cut at 2 KB.

`runChecks(tutorial, step, source, env, onResult?)` loads the tables, installs the
source, runs the checks of the step and of every step before it, in order, and
uninstalls the source at the end, whatever happened. A check that throws anything
fails with that error's message (and the line of the reader's code, for an
`ExtensionError`), and the next one still runs; a failed install fails every
check with the install's error. `onResult` is told each result as soon as it is
known, so the check worker can send it to the page before the next check runs.
The caller gives the Database and the SQLite (`env`): the tests give
`openNodeSqlite()`, the workbench's check worker sqlite-wasm, so `extend/` imports
neither. `runChecks` is in `run-checks.ts`, apart from `checks.ts`, because it
imports the loader: the workbench's page imports the tutorials (their steps and
the names of their checks) and `API_DOCS`, but not the loader, so its bundle
does not take in sucrase; only the workers load code (`test/architecture.test.ts`
checks it).

The tutorial **"Add a function: `timestamp_diff`"** (`tutorials/timestamp-diff/`)
has the reader write `timestamp_diff(unit string, start timestamp, end timestamp)
→ int`: the whole units from start to end, rounded toward zero. Step 1 has the
fixed units (microsecond to week), compared with SQLite. Step 2 has the calendar
units (month, quarter, year), compared with a table of expected values: a month is
complete only once end reaches start's day of the month and time of day, so
2024-01-31 to 2024-02-29 is 0 months. Step 3 has nulls, dates (a date counts from
its midnight), the unit's case, an unknown unit (an `ExecutionError` listing the
units) and a query over a table of trips, on both engines. Its tests check that
each step's checks fail on the step's starter code and pass on its solution, and
that each check fails on a copy of the solution broken the way the check is about.

The tutorial **"Skip files: predicates the statistics can use"**
(`tutorials/pruning-ranges/`) has the reader write one optimizer rule,
`pruning_ranges`, registered before `file_pruning`. File pruning reads only a column
compared with a literal, so `date_trunc('day', ts) = date '2024-01-15'` reads every
file. For each conjunct of a Filter directly above a Scan that it understands, the
rule adds an implied range on the plain column, a range that holds for every row
the conjunct holds for, and keeps the conjunct, so the rows can't change: here
`ts >= TIMESTAMP '2024-01-15 00:00:00' AND ts < TIMESTAMP '2024-01-16 00:00:00'`.
Step 1 has `date_trunc(unit, c) = L` (on a date or timestamp column) and
`to_date(c) = L`, and the fixpoint: the rule adds only what the filter does not
have yet, compared by `toString()`. The starter gives `unitAround(us, unit)`, the
start of a unit and of the next one. Step 2 has `c LIKE 'prefix%'`: the range from
the prefix to the prefix with its last code point increased (U+10FFFF is dropped
first; an empty prefix adds nothing). Step 3 has `<`, `<=`, `>` and `>=`, the
literal on the left, and a filter that keeps no row (an `=` with a literal that is
not the start of a unit, or a comparison with null), next to which the rule adds
`c = NULL`, which file pruning skips every file for; and it leaves conjuncts inside
OR and NOT, and `<>`, alone. Its checks query two tables in sorted order across
small files (`rides`, with timestamps and dates, and `words`). Each case runs
on both engines, with the rule and without it, against SQLite (which gets its own
version of the WHERE clause, LIKE written as GLOB, since SQLite's LIKE ignores
case), and checks which files the scan keeps: those whose min/max can hold a value
in the case's range, or none, or all of them. Its tests also check that with the
reference solution `date_trunc('day', pickup_time) = date '2024-01-15'` reads at
most 2 of the NYC taxi trips' 13 files.

The tutorial **"A range join"** (`tutorials/range-join/`) has the reader write one
join strategy, `range_join`, for a condition that puts a column x of the probe side
between two columns of the build side: a lower bound `lo <= x` (or `<`) and an
upper bound `x <= hi` (or `<`), written either way round (`BETWEEN` arrives as such
a pair), with any other conjuncts beside them. Step 1 has `plan` find the range and
return the positions of x, lo and hi and whether each bound is inclusive, or null
when there is no range; the starter's `build` and `probe` give every row, so the
rows are right from the start. Step 2 has `build` sort the rows with no null bound
by lo and record the widest interval, and `probe` find by binary search the rows
whose lo holds and walk back while lo is at least x minus the widest width, giving
the rows whose hi holds. Step 3 has `plan` keep the nested loop (return null) when,
by the estimates and the cost model's constants, the index costs more: `workers × n
× 6 log2 n + m × (6 log2 n + 3 × nodes)` against `m × n × 3 × nodes`, for m probe
rows, n build rows and a condition of that many nodes. Its checks run joins of
`events` with three tables of intervals on kostka's engine, compare their rows with
SQLite (inner and left joins, overlapping intervals, null bounds, inclusive and
exclusive bounds) and look at which operator ran; two of step 2's count the
candidates against the pairs that match, and one compares the simulated time with
the nested loop's (`indexedJoins` off), under the cost model with no IO cost. The
examples join the NYC taxi trips with the tutorial's own table `slots`, the 2,976
15-minute slots of January 2024. Its tests also check that with the reference
solution that join gives the nested loop's rows in under a fifth of its simulated
time.

## Workbench (`ui/`, built into `docs/`)

A single page; the engine runs in a **Web Worker** so loads and queries never block
it. Catalog and data files live in OPFS, so tables survive a reload; where OPFS is
not available (another tab holds it, a private window) everything is in memory.

- **Session** (`session.ts`) answers the page with JSON-friendly values: reference
  data (`info`: storage, engines (with their kinds of step), rules (an extension's
  with its name), cluster options, types, generators, TPC-DS scales, examples,
  functions; `schema` for completion), tables (`tables`, `table` at any version,
  create, drop, revert, settings, and `createMissingTables(tables)` for a tutorial's
  example tables), loaders with progress events, and queries:
  `check(sql)` (parse and analyze for the editor), `compile`, `step(from)` (the next
  step after `from`, running the simulation only when that step has not happened
  yet), `next(from)` (the next step where a unit ran, by the engine's `unitSteps`:
  for kostka, the next split processed), `wave`, `finish`, `run`, `stopNode(n)` (a
  failure at the latest step), `state(at)` (the engine's state after any step, with
  the error and the first result rows), `close`. Answers carry the state, its step
  and the steps the page does not have yet. It also holds the reader's extension, at
  most one at a time: `installExtension(code, name)` uninstalls the one installed
  before, if any, installs this one and answers with the functions and rules it added
  (from then on they work in every query, and `info()` lists them: a function with
  its signature, a rule marked as the extension's); `uninstallExtension()` removes
  it. A failed install rejects with its `ExtensionError` and leaves no extension
  installed, not even the one before. Nothing can stop synchronous code in this
  worker, so the page installs only code whose checks passed in the check worker.
- **RPC** (`rpc.ts`, `worker.ts`): `{id, name, args}` → `{id, ok, value | error}`, with
  progress `{id, event}`; calls run one at a time.
- **Check worker** (`check-worker.ts`, `checks-client.ts`): a tutorial step's
  checks run in a worker of their own, so code that never ends can't hang the
  page. `runStepChecks(tutorial, step, code, runner)` starts a fresh check worker
  for every run and sends it `{tutorial, step, code}`. The worker opens a fresh
  in-memory Database (sqlite-wasm `:memory:`, a `MemoryFileStore`, every engine)
  and a reference SQLite, runs `runChecks`, and answers each check's result as
  soon as it has run (`{kind: "result"}`), then `{kind: "done"}`, or
  `{kind: "error"}` when the checks could not run. The page terminates the worker
  when it is done, or after 20 s: then every check without a result is
  "stopped: the checks took longer than 20 s; look for a loop that never ends",
  and the ones answered before keep their results. The page checks that the
  results come in the order the checks run (the worker sends what `runChecks`
  reports, in order by construction). The worker and the timer are parameters
  (`CheckRunner`; the page gives `browserRunner()`), so the tests drive a run
  with a fake worker and a fake clock.
- **Editors** (`editor.ts`): CodeMirror 6. The SQL editor has completion of
  tables, columns (with their types, through aliases) and functions (with
  signatures) from the catalog, and squiggles under parse and analysis errors as
  you type. The code editor (the Learn tab's) holds TypeScript
  (`@codemirror/lang-javascript`; highlighting only, types are not checked) and
  marks the lines an error is at.
- **Learn tab** (`app/learn.tsx`, `app/learn-state.ts`): tutorials in which the
  reader writes an extension (see [Extending kostka](#extending-kostka-extend)). It
  opens on the list of tutorials. A tutorial's page has its steps down the left, each
  locked, open or passed: a step is locked until every step before it has passed.
  Then the current step's instructions (headings, paragraphs, lists and code, in the
  small format `app/instructions.ts` reads) and the API members it uses, the editor
  with the reader's code (one file, carried over from step to step; a step's starter
  code is merged at its marker the first time the step opens), and Run checks, which
  runs the step's checks and every earlier step's in the check worker. The results
  show one line per check (passed, failed with its message, or stopped), and the line
  of an error (a syntax error, or an `ExtensionError`) is marked in the editor. Once
  a step's checks pass: Next step, and Try it in a query, which installs the code
  into the engine's worker (`installExtension`), asks for `info` again (so completion
  offers the new functions with their signatures), loads the NYC taxi tables if they
  are missing, creates the tutorial's example tables that are missing (the Session's
  `createMissingTables`, which leaves a table of that name that exists as it is),
  and opens the step's example in a new query tab. Reset step puts back the code the
  step started with, after a confirmation; Show solution shows the step's reference
  solution, read only, beside the reader's code; Reference lists the members of the
  `kostka` object (`kostka.docs`) and the types they take
  (`API_TYPES`: a function, an overload, the SQL types and their values). Each
  tutorial is kept in `localStorage` under `kostka.learn.<id>`: the code, the steps
  passed, whether the code as it is passed its last run of checks (editing it makes
  that false), and the code each step started with. A missing or corrupt value starts
  the tutorial over. When the page loads, it installs the code of the first tutorial
  whose code passed its last run, and no other: code that hung the page, or failed,
  is not installed again. Nothing can stop code in the engine's worker, so a function
  that loops forever in a query hangs the engine until the page is reloaded.
- **Tutorials** (`app/tutorial.tsx`): a Tutorial button opens six guided scenarios
  and, under "Extend kostka", the Learn tab's tutorials (which open on that tab).
  The scenarios:
  your first query (NYC taxi), how the work is split (SSB Q2.1: broadcast and shuffle
  joins, splits, partitions), a worker fails (NYC taxi on 3 nodes: node 1 stopped on
  the Nodes tab, and its worker W1 with it; lost outputs, recovery, then every node
  stopped), what the optimizer saves you (SSB Q4.1 with
  rules turned off: refused cross joins, then the cost of reading every column),
  Spark-style: stages, shuffles and slots (the sample on the Spark-style engine:
  "revenue per city" shuffles and "orders from one city" broadcasts, a higher threshold
  broadcasts the first too, 2 slots per executor on 1 core run tasks side by side,
  one computing while the other reads; the Nodes tab's CPU and network charts on its
  2 nodes, and the charts as they were at an earlier step; and a node stopped in the
  last stage gives FetchFailed and a resubmitted stage), and skew (the
  taxi trips joined on their skewed payment type, on 4 nodes with the cost model:
  broadcast spreads the work, a shuffle join puts 94% of the trips in one partition,
  one kostka worker or one Spark task does most of the work, and why more partitions
  don't help; it starts on kostka and switches to the Spark-style engine). kostka's
  tutorials run on kostka: starting one sets its query's engine to kostka. Each
  loads its data if needed and opens its query; a callout shows one step at a time and
  a ring marks the element it is about (`data-tour` attributes; a control inside the
  closed Options is marked by Options). A step asks for at most one action, and the
  step after an action points at what it did (the plan, the banner, the timeline, the
  result, a stopped node, the failure). Steps that ask for an action move on once
  the reader has done it, judged from the query's state and a count
  of the controls used; the reader always uses the real controls.
- **App** (`app/`, Preact): a Tables tab (load CSV, NYC taxi, SSB, TPC-DS or a
  sample, create empty tables; a table's rows at any version, history and revert,
  data files with their statistics, a generator), the Learn tab (above) and a tab per
  query: the SQL, the options to compile with: the **engine** ("kostka (pipelines)"
  or "Spark-style (stages and tasks)"), then five groups (optimizer rules, all of
  them selected in a new tab, an extension's marked with its name; the engine's own
  settings: for kostka, join distribution, shuffle partitions, runtime filters and
  join strategies (`indexedJoins`); for Spark, executors per node, slots per
  executor, the broadcast threshold, shuffle partitions and max task failures;
  cluster: nodes, cores per node, memory, disk, IO speeds; data flow: batch and split
  size; simulation: CPU time), Compile / Step /
  Next split (Next task) / Wave / Finish / Run, a history slider over every step, a
  banner saying what the step shown did, and views: plan (as a tree joined by lines,
  by stage: the analyzed plan, then the plan after each rule; a rule that changed
  nothing is marked), program (a graph of pipelines and output buffers joined by
  lines along which data flows, left to right on a wide screen and top to bottom on a
  narrow one; an operator with 10% or more of the operators' time so far carries a
  heavy icon, and the heavy operators are listed under the graph at every step;
  clicking a pipeline, an operator or a buffer highlights its lines and shows its
  state in a popover next to it (Escape or a click elsewhere closes it); the view
  opens on the pipeline that matters at the step shown), **query state** (what the
  coordinator sees, drawn rather than listed: the workers, up or gone, with their
  queues (2 × cores places, for splits of every pipeline; a split run again shows its
  attempt); each pipeline's splits as a grid colored by status and worker; each
  output buffer as partitions × outputs, by holder, with owners and lost outputs;
  lineage: hover a split or an output to see what it reads and what reads it; runtime
  filters), workers (the timeline, with a row per node, a lane per core of its worker
  and one for its prefetches; each worker with the node it is on, the split running
  on each of its cores at the step shown, the time its splits took by category, its
  queued splits with what was prefetched for each (reading, in memory, on disk, or
  dropped), cached tables, and what its memory manager holds in its memory share (the
  node's memory) and on disk; a worker whose node is gone says so), **nodes** (the
  machines, the same for every engine: a full-width card per node with its status,
  cores, memory and disk, the engine's threads on it, the bytes it read, sent and
  received and moved to and from its disk, a Stop button (a failure: the node is gone
  now, with every runner on it; only at the latest step), and four charts over
  simulated time, drawn by uPlot from the node's series in the state: CPU (busy
  cores, 0 to 100%), network in and out, disk read and write (MB/s, scaled to the
  busiest node), and memory and disk used (MB, each on its own axis, to the largest
  capacity); each chart has a time axis in ms and a value axis in its unit, and every
  chart has the same time axis, to the latest step's time, and a dashed line at the
  step shown, so going back in the history shows the charts as they were then. The
  charts share one cursor: pointing at a time on any chart shows, in the legend of
  every chart on every node, each series' value at that time (`app/charts.ts` makes
  the data, `app/nodes.tsx` draws it). A gone node's charts are flat from its stop
  on, but its card's numbers (busy time, bytes moved, peaks) still count the work its
  units had done ahead of the stop, work that was lost with it and runs again
  elsewhere), steps (the list, filtered by kind, each with its commands and events;
  click one to go to it), trace (one Gantt tree on one time axis from the start of
  parsing: parse, analyze, each optimizer pass and physical planning in real time,
  then the simulated execution from where compilation ended, with a line marking the
  switch; execution goes down to pipelines and then workers, each split a bar in its
  pipeline's color, of 20) and result. All of them show the query as it was right
  after the step chosen. The timeline has a row per node and a lane per thread in it,
  named by the engine (kostka "W0 · core 0" and "W0 · prefetch"; Spark "executor 0 ·
  slot 1"); a unit's time waiting for a core, the network or the disk is hatched, a
  pattern for each, with a legend. Plan, nodes, steps, trace, the timeline and result
  are shared by every engine (`app/timeline.tsx`, `nodes.tsx`, `events.tsx`,
  `trace.tsx`), and the engine's own tabs come between Plan and Nodes; program, query
  state and workers are kostka's own (`app/engines/kostka/`), and the query tab picks
  an engine's views by `state.engine` (`app/engines/index.ts`). The Spark-style
  engine's own views (`app/engines/spark/`) are in Spark's orange, and the query's
  header says "Spark-style engine": **Plan by stage** (in place of Program: the
  stages as cards in columns from the scans to the result, each with its operators in
  a WholeStageCodegen box and its Exchange or BroadcastExchange as the edge to the
  stages that read it; click a join to see why it was broadcast or shuffled), **Jobs
  · Stages · Tasks** (in place of Query state, after Spark's web UI: jobs with their
  stages done; stages with their attempt, tasks done, running and failed, input,
  shuffle read and write, spill and time; the tasks of the stage chosen with
  partition, attempt, executor, slot, status, time, spill and error) and
  **Executors** (in place of Workers: the timeline, each executor with its node, its
  slots, busy or free and with which task, its memory share and the memory per
  running task, what its memory manager holds in memory and on disk, its shuffle
  files and broadcasts, and failed tasks; an executor whose node is gone says so).

`npm run dev` rebuilds on every change and serves `docs/` on http://127.0.0.1:8765
(unminified, with source maps). `npm run build` bundles `src/ui/main.tsx` →
`docs/app.js`, `src/ui/worker.ts` → `docs/worker.js` and `src/ui/check-worker.ts`
→ `docs/check-worker.js` (esbuild, class names kept: plan nodes are named by their
class), and copies `sqlite3.wasm`, the stylesheet and `index.html`.

## Tests (`test/`)

`node --test`, mirroring `src/`, in two tiers:

- **The full tier** (`npm run test:full`, and CI on every push): every case of every
  test, each file in its own process. It takes about 30 s on CI, and about 6 minutes on
  a small machine (a Raspberry Pi with 4 cores and 1 GB of memory).
- **The local tier** (`npm test`): every test file, but the large matrices of cases
  run a small, fixed part of their cases. It takes about 47 to 51 s on that small
  machine, under its limit of a minute. Run it while you work; CI runs the full tier.

What runs where: on the Pi, while you work, the local tiers (`npm run test:changed`,
`npm test`, and `npm run tla` when the model changes); on CI, on every push, the type
check and the full tiers (of the tests, and of the model checks: see
[The model](#the-model-tla)). Read a failure on CI with
`gh run view <run-id> --log-failed` rather than running the full tier on the Pi.

A test picks its cases with `pick(cases, local)` from `test/helpers/tier.ts`: all of
them in the full tier (`KOSTKA_TESTS=full`), and only the ones `local` names in the
local tier, so the choice is written next to the cases, and is the same on every run.
A test that loops over the cases it picked still checks that it reached each of them.
A single test, or a whole file, that runs only in the full tier is declared under
`if (full)`.
What the local tier cuts:

- SQL against SQLite: every query, on one kostka configuration (2 nodes of 2 cores,
  with small batches and splits) and one Spark-style one (2 executors of 3 slots on
  each of 2 nodes of 2 cores, no broadcasts), not all 20. Spark-style stages as
  barriers: two queries with a join, on that one configuration (the join of three
  tables, which has the most stages, and the cross join, the only one there with a
  broadcast job).
- The golden fixture: every query on 4 nodes with 1 core, not on 1, 3 and 4 nodes
  with 1 and 2 cores.
- Recovery: a worker or a node is stopped at one step of each query, not at every
  third (or fourth) step; the Spark-style recovery runs revenue per city only. Every
  node's metrics: the series of the sort that spills and two runs alike with kostka
  only, one stop with the Spark-style engine only, and the empty table with both.
  What a stop finds prefetched (the kostka trace): the two stops that find what it
  looks for, not every third step until both are found.
- The Spark-style planner: no SSB Q4.1 at scale 0.1 (generating it takes about a
  minute there), and the stages of SSB Q2.1 only, not of TPC-DS q65, at scale 0.002
  rather than 0.01 (1 s to generate, not 5); its plan still has shuffles, broadcasts
  and a scan of more than one file.
- The timestamp_diff tutorial: step 2's starter and step 3's solution, not every
  step's starter and solution, and two copies of the solution broken the way a check
  is about (the month rule, an unknown unit), not one for each of the 12 checks.
- The pruning_ranges tutorial: step 1's starter and one broken copy (a rule that
  skips a filter with several conjuncts), not every step's starter and solution
  and a copy for each of the 13 checks; the rule with no fixpoint guard and the NYC
  taxi trips (loading them takes about 9 s) run in the full tier only.
- The range_join tutorial: step 1's starter and one broken copy (no walk back over
  overlapping intervals), not every step's starter and solution and a copy for each
  of the 10 checks; the example join with the reference solution on 40 made-up
  trips with no IO cost, not on a day of the NYC taxi trips (14 s as a nested loop),
  and the steps' examples on 3,500 made-up trips, not on the NYC taxi trips.
- These files run only in the full tier, each saying why in its first comment: their
  setup alone (generating or loading the tables, and copying them into SQLite) takes
  too much of the minute: `test/loaders/tpcds.test.ts` (about 50 s),
  `test/loaders/ssb.test.ts` (about 13 s) and `test/loaders/taxi.test.ts` (about 15 s).

Starting a Node process for each test file costs about a second of CPU, so
`tools/test.ts` runs the local tier as 2 groups of files side by side, each group in
one process (`node --test --test-isolation=none <files>`), and keeps Node's compile
cache in `.cache/node`. Test files in a group share a process, so a test keeps its
state in its own objects, not in globals. Memory sets the number of groups: a group's
process grows to 150-210 MB, and the Pi has 906 MB, so 4 groups swap (55-87 s, with
fewer tests) where 2 do not. The run ends with its slowest group, so the groups are
balanced by time: `SLOW_FILES` in `tools/test.ts` lists the test files that take far
longer than the rest, with their seconds as measured on the Pi, and the files are
handed out slowest first, each to the group with the fewest seconds so far. Each
group's line in the output gives the seconds it was counted as; when the groups'
times drift apart, measure the slow files again.

**Only the affected tests** (`npm run test:changed`, or `npm run test:changed -- main`
to compare with a commit other than `HEAD`): `tools/affected-tests.ts` takes the files
changed since that commit from git (staged, unstaged and untracked), and runs, in the
local tier, only the test files whose imports reach one of them. It follows every
relative import from each test file, transitively through `test/`, `src/` and `tools/`:
`import … from`, `export … from`, `import("…")`, and `new URL("…", import.meta.url)`
(so a change to `test/fixtures/golden-kostka.json` runs the golden test). Text in
comments and strings that looks like an import counts too: it can only run more tests,
never fewer. `test/architecture.test.ts` reads the files of `src/` as text instead of
importing them (it checks the layers' imports), so any change under `src/` runs it;
that rule is written out in `READS_AS_TEXT`, for a new test that reads files the same
way. A change to `package.json`, `package-lock.json`, `tsconfig.json` or
`tools/test.ts`, or to a file in `test/helpers/` that no test imports (yet), runs
every test file. A change no test reaches (the README, a skill) runs nothing, and says
so. It prints each test file it runs and the changed files that file reaches, runs
them with the local tier's runner (`tools/test.ts`, given the files: up to 2 groups
side by side; every file, as `npm test` does, when everything is selected), and exits
1 when a test fails. Use it while you work; run `npm test` before you push.

**CI on task branches:** `.github/workflows/deploy.yml` runs on pushes to `main` and
to `task/**`, and on pull requests. Its checks run as parallel jobs: `typecheck`;
`prose` (below); the full tier of the tests as one `test` job per group of test files
(`test (spark)`, `test (loaders)`, `test (kostka-and-the-rest)`); and the model
checks, one `tla` job per configuration of both tiers, the traces and the mutations.
A first job, `lists`, makes the two lists with `tools/ci.ts`: the groups are written
out in `TEST_GROUPS`, by folder or file, and it fails when a test file is in no group
or in two, so a new test file must be placed in a group (its folder may already be
one) before CI runs it. `node tools/ci.ts test <group>` runs one group's full tier,
as its job does. `build` and `deploy` need every check, and run only on `main`. A
task of a project in `work/` pushes its branch to `task/<project>/<task-id>` at
checkpoints and goes on working; a newer push to a task branch cancels the run before
it, since only the last commit counts. The task merges into `main` only when the run
on its last commit passed.

Its limit: most test files import `src/node.ts`, which reaches both engines, so a
change in `src/core/`, `src/sql/` or an engine still runs most of them, and then it
takes about as long as `npm test`. That is correct: those tests do depend on it.

**Prose line width** (`npm run lint:prose`, or `npm run lint:prose -- main` to
compare with a commit other than `HEAD`): `tools/prose-width.ts` fails when a line of
prose added or changed since that commit is longer than its file's width, and names
each one with its file, line and length. Markdown is 85 columns wide (this README's
width); a comment in code (`.ts`, `.tsx`, `.js`, `.mjs`) is 90 columns, indentation
included. Only the changed lines count (`git diff` against the merge base, and every
line of an untracked file), so the long lines already in the repository don't fail
it. Lines that can't be wrapped are skipped: code blocks and Mermaid, a file's front
matter, table rows, headings, a line that is one word, and a line whose longest word
(a URL, a path) doesn't fit on a line of its own. So are the notes in `work/` and
`LEARNINGS.md`, which are not wrapped by hand. Run it before you push; CI runs it as
the `prose` job on every push: on a task branch it compares with `origin/main`, on
`main` with the commit `main` was at before the push.

What the full tier checks: query results against SQLite (`node:sqlite`) on the same
rows: hand-written queries over small tables (on kostka with 1 to 4 nodes, every join
strategy, small batches and splits, and 2 nodes of 2 cores; on the Spark-style engine
with 1, 3 and 4 nodes, 1 and 2 cores, and broadcasts off or always, 2 executors of 3
slots per node, and the defaults on 4 cores), and every NYC taxi, SSB and TPC-DS
example on 1, 4 and 8 nodes, ignoring row order unless the query sorts. The
Spark-style engine's tests (`test/engines/spark/`) cover the planner (broadcast or
shuffle, jobs, stages and task counts), the driver and the executor with no
simulation, stages as barriers, slots and cores, executors per node and slots per
executor (placement, memory shares, a node with 2 executors stopped at many steps,
more slots than cores), recovery from a node stopped at 20 steps, out of memory after
4 attempts, and a sort that spills; the shared kernels have their own
(`test/core/kernels.test.ts`). kostka's steps and rows are checked against a fixture
(`test/fixtures/golden-kostka.json`), on 1 and 2 cores, recorded before the engine
seam and again when nodes got threads and separate resources, which changed the
times; the runs on 2 cores have their own entries, recorded when a worker began to
run a split per core; all were recorded again when workers began to prefetch. A toy
engine registered only in the tests runs through the Database and the Session, the
cluster's parts have unit tests with no engine, and a test checks that the shared
layers import no engine. Also: functions and casts (including int overflow), the
parser and analyzer (errors and their spans), each optimizer rule, execution (the
protocol's order, partition owners and moves, cutting splits from outputs,
self-contained splits, limits, spilling, out of memory, recovery from a stopped node
at every step of a query, with the same result), the catalog (commits, conflicts,
time travel, revert), storage (Parquet round trips, statistics, sketches), the writer
(compaction, retries), CSV, NYC taxi loading, SSB and TPC-DS generation, the Session,
where the Nodes tab's charts put each value of a node's series, and the time a
worker's or an executor's units took.

`npm run tla` is a separate check, with no part in `npm test`: TLC checks the model
of the coordinator protocol (`tla/`) on every configuration of the local tier
(`MCScan`, `MCScanErrors`, `MCShuffleJoin`, `MCShuffleJoinLive`, `MCBroadcast`,
`MCLimit` and `MCTwoCores`; `npm run tla -- --full` and CI check the full tier's
too), and fails on any property violated except a known bug (see
[The model](#the-model-tla)); then it checks that traces of real runs (the
recovery test's queries, with nodes stopped) are behaviours of the model, and that
the bad traces in `tla/bad-traces/` are rejected. And `npm run tla -- --mutations`
checks that each property catches the bug it is for.
