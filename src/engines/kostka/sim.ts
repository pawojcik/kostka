// kostka's engine on the simulated cluster: the coordinator and workers (the domain)
// wired to the shared infrastructure (cluster/). This file is the adapter between
// them; it decides nothing about the query.
//
// - Nodes: the cluster (cluster/cluster.ts) is built before the engine starts, and
//   given to it. It places `workersPerNode` workers on each node, in turn: worker w is
//   on node `w % nodes`. Each worker runs its splits on a thread of its own on the
//   node (a worker runs one split at a time; cluster/thread.ts): the split waits for
//   the node's cores, network and disk only when they are busy. A worker may hold
//   its share of the node's memory (the node's memory / the workers on it), and
//   keeps its pieces in the node's block store, with the other workers on the node.
// - Transport and executor: the shared event loop (cluster/loop.ts). Commands reach
//   their worker at once; a worker's events go through the loop's queue, so the
//   coordinator handles them in the order they happened. A split runs atomically,
//   laid out on its worker's thread by its RunContext.
// - Data plane: a worker reads a piece (a block) from the node holding it: the node
//   of the worker that wrote it. A piece on its own node is a local read, with no
//   network.
// - Failures: `stopNode(n)` stops node n just before the next thing happens. The
//   events its workers sent that were not delivered yet are lost with it, their
//   pieces are gone (reading one fails with PieceLostError), and the coordinator gets
//   a WorkerGone for each worker on the node.
//
// It also keeps the history (cluster/loop.ts's History): every message, grouped into
// steps (a coordinator decision with the event it handled and the commands it sent;
// a split a worker ran with the event it sent), and, after each, every node's frame
// and the frames of the workers on it. The coordinator's QueryState keeps its own
// history, so `state(at)` puts the two together. In the state, `nodes` are the
// machines only, and `workers` are kostka's workers, each with the node it is on.
//
// Beside each step's text, it keeps the step's commands and events as the values they
// were (the same objects, by reference), lost events included, and the events the
// coordinator took and ignored; and which node stopped before which step. trace.ts
// reads them to export the run in the model's terms (tla/).

import { ExecutionError, internal } from "../../core/errors.ts";
import { toJson } from "../../core/json.ts";
import type { Row } from "../../core/types.ts";
import type { PlanNode } from "../../sql/plan.ts";
import type { Cluster } from "../../cluster/cluster.ts";
import type { DataPlane } from "../../cluster/blocks.ts";
import type { Node } from "../../cluster/node.ts";
import { EventLoop, History, type LoggedMessage, type Runnable } from "../../cluster/loop.ts";
import type { Thread } from "../../cluster/thread.ts";
import type { ExecEvent, ExecState, Execution } from "../../execution/engine.ts";
import { outputKey } from "./physical/buffer.ts";
import { CATEGORIES } from "./physical/context.ts";
import type { OperatorInstance, SourceInstance } from "./physical/operator.ts";
import type { PhysicalPlan } from "./physical/pipeline.ts";
import { Coordinator, type Decision, type Refs, type StepKind } from "./coordinator/coordinator.ts";
import type { SplitState } from "./coordinator/state.ts";
import { describeMessage, type Command, type CoordinatorEvent, type Message, type UnitReport, type WorkerEvent } from "./protocol.ts";
import { WorkerNode, type SplitHooks, type Work } from "./worker/worker.ts";
import { RunContext, timed, timedSource } from "./unit-context.ts";

export interface UnitRecord {
  id: number;
  pipeline: number;
  worker: number;
  /** Its worker's thread, by its number on the node. */
  thread: number;
  split: number;
  attempt: number;
  label: string;
  report: UnitReport | null;
  /** Why it failed, if it did. */
  failed: string | null;
  start: number;
  end: number;
  /** The step it ran in. */
  seq: number;
}

/** A message of a step as the value it was: what trace.ts reads. */
export interface SentMessage {
  /** "ignored": an event the coordinator took after the step and changed nothing
   * for (it came from a gone worker or an old attempt, or the query was over); no
   * step of the history shows it. */
  readonly dir: LoggedMessage["dir"] | "ignored";
  readonly message: Message;
}

/** A node stopped just before step `before` (the WorkerGone of its workers). */
export interface NodeStop {
  readonly node: number;
  readonly before: number;
}

/** A message of the step being made: its line in the log, and its value. */
interface Noted {
  readonly logged: LoggedMessage;
  readonly sent: SentMessage;
}

/** A split a worker could start: on its worker's thread. */
interface QueuedSplit extends Runnable {
  readonly worker: WorkerNode;
  readonly work: Work;
}

/** A worker as kostka's views show it: its queues and cache, and the node it is on. */
export type WorkerFrame = ReturnType<WorkerNode["state"]> & {
  readonly node: number;
  /** Its thread on the node: its lane on the timeline. */
  readonly thread: number;
  /** "gone" once its node is. */
  readonly status: "up" | "gone";
};

const plural = (n: number, word: string) => `${n.toLocaleString("en")} ${word}${n === 1 ? "" : "s"}`;
const msOf = (ns: number | null) => (ns === null ? null : ns / 1e6);

/** The step's refs, from the coordinator's refs (its worker gives the step's node). */
function refsOf(r: Refs): Record<string, number> {
  const refs: Record<string, number> = {};
  for (const k of ["pipeline", "split", "buffer", "partition"] as const) {
    const v = r[k];
    if (v !== undefined) refs[k] = v;
  }
  return refs;
}

export class SimExecution implements Execution {
  readonly engine = "kostka";
  readonly plan: PhysicalPlan;
  /** The machines it runs on, given to it. */
  readonly cluster: Cluster;
  readonly coordinator: Coordinator;
  readonly workers: WorkerNode[];
  /** How many workers each node runs. */
  readonly workersPerNode: number;
  /** The node each worker is on: worker w on `placement[w]`. */
  private readonly placement: readonly number[];
  /** Each worker's thread: `threads[w]` runs worker w's splits. */
  private readonly threads: readonly Thread[];
  readonly units: UnitRecord[] = [];
  private readonly loop: EventLoop<CoordinatorEvent, QueuedSplit>;
  /** After each step: every node, and the frames of the workers on it. */
  private readonly history: History<readonly WorkerFrame[]>;
  private readonly plane: DataPlane<Node>;
  /** The optimized plan's node numbers (planIds), for the operators' nodes. */
  private readonly planIds: ReadonlyMap<PlanNode, number>;
  /** The event the coordinator is handling: its decisions log it. */
  private handling: { event: CoordinatorEvent; at: number; extra: Noted[] } | null = null;
  /** Each step's messages as values, by step: `sent[seq]`. */
  private readonly sent: SentMessage[][] = [];
  /** The nodes stopped, in order. */
  private readonly nodeStops: NodeStop[] = [];
  /** The error a failed split threw: the step that records the failure throws it. */
  private error: Error | null = null;
  private thrown = false;

  /** `workersPerNode` workers on each of the cluster's nodes (checked by the engine's
   * settings). */
  constructor(plan: PhysicalPlan, cluster: Cluster, planIds: ReadonlyMap<PlanNode, number>, workersPerNode = 1) {
    this.plan = plan;
    this.cluster = cluster;
    this.planIds = planIds;
    this.workersPerNode = workersPerNode;
    const config = cluster.config;
    this.plane = cluster.plane;
    // in turn: worker w on node w % nodes, so W0 to W(nodes - 1) are one per node
    const nodes = cluster.nodes.length;
    this.placement = Array.from({ length: nodes * workersPerNode }, (_, w) => w % nodes);
    this.threads = this.placement.map((n) => cluster.thread(n));
    const nodeOf = (w: number) => this.nodeOf(w);
    const measured = config.cpu === "measured";
    const ports = {
      begin: (w: WorkerNode, work: Work, hooks: SplitHooks, start: number) =>
        new RunContext(this.threadOf(w.id).begin(start), w.id, nodeOf, work, hooks, config.batchRows, config.cpu, this.plane),
      instrument: measured ? timed : (_: unknown, i: OperatorInstance) => i,
      instrumentSource: measured ? timedSource : (_: unknown, i: SourceInstance) => i,
    };
    this.workers = this.placement.map((n, w) => {
      const node = cluster.node(n);
      // the node's memory, split evenly between the workers on it
      const share = Math.floor(node.memory.capacity / workersPerNode);
      return new WorkerNode(w, plan, ports, { memory: node.memory, disk: node.diskSpace, blocks: node.blocks }, share);
    });
    this.loop = new EventLoop(cluster, {
      deliver: (event, at) => {
        this.handling = { event, at, extra: [] };
        this.coordinator.on(event, at);
        this.ignored();
      },
      runnable: () => this.workers.flatMap((w) => {
        const work = w.next();
        return work ? [{ thread: this.threadOf(w.id), arrived: work.at, worker: w, work }] : [];
      }),
      run: (u, start) => this.runUnit(u.worker, u.work, start),
    });
    this.history = new History(cluster.nodes, (n) => this.workersOn(n.id).map((w) => this.frameOf(w)));
    this.coordinator = new Coordinator(plan, { workers: this.workers.length, splitRows: config.splitRows, queueDepth: 2 }, {
      decide: (d, now) => this.decided(d, now),
      seq: () => this.events.length,
    });
    this.coordinator.start(0);
  }

  get events(): readonly ExecEvent[] {
    return this.history.steps;
  }

  private threadOf(worker: number): Thread {
    const t = this.threads[worker];
    if (!t) throw internal(`there is no worker W${worker}`);
    return t;
  }

  private workerOf(i: number): WorkerNode {
    const w = this.workers[i];
    if (!w) throw internal(`there is no worker W${i}`);
    return w;
  }

  /** The node worker `w` is on. */
  nodeOf(w: number): number {
    const n = this.placement[w];
    if (n === undefined) throw internal(`there is no worker W${w}`);
    return n;
  }

  /** The workers on node `n`. */
  private workersOn(n: number): WorkerNode[] {
    return this.workers.filter((w) => this.placement[w.id] === n);
  }

  explain(): string {
    return this.plan.explain();
  }

  // --- the transport and the history ------------------------------------------------

  private log(m: Command | CoordinatorEvent, dir: LoggedMessage["dir"], at: number): LoggedMessage {
    if (m.type === "WorkerGone") return { dir, type: m.type, from: "simulation", to: "coordinator", ms: at / 1e6, text: describeMessage(m) };
    const w = `W${m.worker}`;
    const toWorker = m.type === "AddSplits" || m.type === "ReleaseBuffer";
    return { dir, type: m.type, from: toWorker ? "coordinator" : w, to: toWorker ? w : "coordinator", ms: at / 1e6, text: describeMessage(m) };
  }

  /** A message of the step being made: its line and its value. */
  private note(m: Message, dir: LoggedMessage["dir"], at: number): Noted {
    return { logged: this.log(m, dir, at), sent: { dir, message: m } };
  }

  /** Step `seq`'s commands and events as the values they were, in the order of its
   * messages (lost events included), then the events the coordinator took after it
   * and ignored. */
  messagesAt(seq: number): readonly SentMessage[] {
    const s = this.sent[seq];
    if (!s) throw internal(`there is no step ${seq}`);
    return s;
  }

  /** The nodes stopped so far, in order. */
  get stops(): readonly NodeStop[] {
    return this.nodeStops;
  }

  /** After the coordinator took an event: if it decided nothing (the event changed
   * nothing), the event belongs to the last step's values, as ignored. */
  private ignored(): void {
    const h = this.handling;
    this.handling = null;
    if (!h) return;
    // the events lost with a node go with the first WorkerGone, which the coordinator
    // always handles: stopNode refuses a query that is over
    if (h.extra.length) throw internal(`the coordinator ignored ${describeMessage(h.event)}, which carries ${h.extra.length} lost events`);
    const last = this.sent[this.sent.length - 1];
    if (!last) throw internal("the coordinator took an event before the query started");
    last.push({ dir: "ignored", message: h.event });
  }

  /** Takes what a worker sent: noted in the step, queued for the coordinator. */
  private drain(w: WorkerNode, into: Noted[]): WorkerEvent[] {
    const out: WorkerEvent[] = [];
    for (const { at, event } of w.outbox.splice(0)) {
      into.push(this.note(event, "event", at));
      // sent from its node: lost with it if the node stops before it is delivered
      this.loop.send(at, this.nodeOf(w.id), event);
      out.push(event);
    }
    return out;
  }

  /** A coordinator decision: the event it handled, and its commands, which reach the
   * workers now; all of it is one step. */
  private decided(d: Decision, now: number): void {
    const msgs: Noted[] = [];
    const touched = new Set<number>();
    if (this.handling) {
      msgs.push(this.note(this.handling.event, "event", this.handling.at), ...this.handling.extra);
      if (this.handling.event.type === "WorkerGone") touched.add(this.nodeOf(this.handling.event.worker));
      this.handling = null;
    }
    for (const c of d.commands) {
      msgs.push(this.note(c, "command", now));
      const w = this.workerOf(c.worker);
      w.handle(c, now);
      touched.add(this.nodeOf(c.worker));
      this.drain(w, msgs);
    }
    this.record(d.kind, d.text, now, d.refs, msgs, touched);
  }

  private record(kind: StepKind, text: string, now: number, r: Refs, messages: readonly Noted[], touched: Set<number>): void {
    const s = this.history.record({ ms: now / 1e6, kind, text, node: r.worker === undefined ? null : this.nodeOf(r.worker), refs: refsOf(r), messages: messages.map((m) => m.logged) }, touched);
    this.sent.push(messages.map((m) => m.sent));
    if (this.sent.length !== s.seq + 1) throw internal(`step ${s.seq} has the values of ${this.sent.length} steps`);
  }

  private frameOf(w: WorkerNode): WorkerFrame {
    return { ...w.state(), node: this.nodeOf(w.id), thread: this.threadOf(w.id).id, status: w.gone ? "gone" : "up" };
  }

  // --- the executor ---------------------------------------------------------------

  private async runUnit(w: WorkerNode, work: Work, start: number): Promise<void> {
    await w.prepare(work);
    const { end, error } = w.run(work, start);
    const msgs: Noted[] = [];
    const out = this.drain(w, msgs);
    const s = work.assigned.split;
    const done = out.find((e): e is Extract<WorkerEvent, { type: "SplitDone" }> => e.type === "SplitDone");
    const failed = out.find((e): e is Extract<WorkerEvent, { type: "SplitFailed" }> => e.type === "SplitFailed");
    this.units.push({
      id: this.units.length, pipeline: work.pipeline.index, worker: w.id, thread: this.threadOf(w.id).id, split: s.id, attempt: work.assigned.attempt, label: s.label,
      report: done?.unit ?? null, failed: failed?.error ?? null, start, end, seq: this.events.length,
    });
    const refs: Refs = { worker: w.id, pipeline: work.pipeline.index, split: s.id, partition: s.partition ?? undefined };
    const att = work.assigned.attempt > 1 ? ` (attempt ${work.assigned.attempt})` : "";
    let text: string;
    if (failed) text = failed.lost ? `W${w.id} ran split ${s.id}${att} of P${work.pipeline.index}, but a piece it reads was on W${failed.lost.worker}, which is gone: SplitFailed` : `W${w.id} ran split ${s.id}${att} of P${work.pipeline.index}, and it failed: ${failed.error}`;
    else if (done) {
      const u = done.unit;
      const io = (u.time.storage + u.time.network + u.time.spill_read + u.time.spill_write) / 1e6;
      const did = [...u.tables, done.pieces.length ? `wrote ${plural(done.pieces.length, "piece")}` : "", done.result ? `${plural(done.result.length, "result row")} for the coordinator` : ""].filter(Boolean);
      const cost = `${(u.time.cpu / 1e6).toFixed(2)} ms CPU, ${io.toFixed(2)} ms IO`;
      const first = u.ops[0], last = u.ops[u.ops.length - 1];
      if (!first || !last) throw internal("a split's report has no operators");
      text = `W${w.id} processed split ${s.id}${att} of P${work.pipeline.index} (${s.label}): ${plural(first.rowsOut, "row")} read, ${last.rowsIn.toLocaleString("en")} into the sink; ${cost}${did.length ? `; ${did.join("; ")}` : ""}; SplitDone`;
    } else throw internal(`W${w.id} ran split ${s.id} and sent neither SplitDone nor SplitFailed`);
    // the nodes it read pieces from served them: their network out changed too
    this.record("process", text, end, refs, msgs, new Set([this.nodeOf(w.id), ...(this.threadOf(w.id).last?.peers ?? [])]));
    if (error) this.error = error;
  }

  /** A failure: node `n` (and the workers on it) stops just before the next thing
   * happens. Throws the cluster's RangeError if there is no node `n`, or it is gone
   * already. */
  stopNode(n: number): void {
    if (this.done || this.coordinator.state.failed) throw new ExecutionError("the query is over");
    const last = this.events[this.events.length - 1];
    const { at, lost } = this.loop.stop(n, last ? last.ms * 1e6 : 0);
    const gone = this.workersOn(n);
    for (const w of gone) w.gone = true;
    // what they sent and was not delivered is lost with the node
    const extra = lost.map((q): Noted => ({ logged: { ...this.log(q.event, "lost", q.at), text: `lost with node ${n}: ${describeMessage(q.event)}` }, sent: { dir: "lost", message: q.event } }));
    this.nodeStops.push({ node: n, before: this.events.length });
    for (const w of gone) {
      const event: CoordinatorEvent = { type: "WorkerGone", worker: w.id };
      this.handling = { event, at, extra: w === gone[0] ? extra : [] };
      this.coordinator.on(event, at);
      this.ignored();
    }
  }

  /** The node worker `w` is on stops, with every worker on it. */
  stopWorker(w: number): void {
    this.stopNode(this.nodeOf(w));
  }

  private check(): void {
    const f = this.coordinator.state.failed;
    if (!f) return;
    if (this.error && !this.thrown) {
      this.thrown = true;
      throw this.error;
    }
    throw new ExecutionError(`the query failed in ${f.unit}: ${f.error}`);
  }

  get done(): boolean {
    return this.coordinator.state.done;
  }

  get elapsedNs(): number {
    return this.loop.elapsed;
  }

  async step(): Promise<boolean> {
    this.check();
    if (this.done) return false;
    const before = this.events.length;
    while (this.events.length === before) {
      if (!(await this.loop.advance())) throw internal("the query is stuck: nothing can happen");
    }
    this.check();
    return !this.done;
  }

  async wave(): Promise<number> {
    const used = new Set<Thread>();
    let ran = 0;
    for (;;) {
      this.check();
      if (this.done) break;
      const a = this.loop.peek();
      if (!a) break;
      if (a.kind === "unit") {
        if (used.has(a.unit.thread)) break;
        used.add(a.unit.thread);
        ran++;
      }
      await this.loop.advance();
    }
    this.check();
    return ran;
  }

  async runConcurrent(onProgress?: () => void): Promise<void> {
    const target = this.coordinator.state.pipelines.filter((p) => p.now.status === "running");
    while (!this.done && target.some((p) => p.now.status !== "done")) {
      await this.step();
      onProgress?.();
    }
  }

  async run(onProgress?: () => void): Promise<Row[]> {
    while (await this.step()) onProgress?.();
    return this.result();
  }

  result(): Row[] {
    if (!this.done) throw new ExecutionError("the query has not finished; step or run it");
    return this.coordinator.rows();
  }

  rows(): readonly Row[] {
    return this.coordinator.rows();
  }

  progress(): { done: number; total: number } {
    const s = this.coordinator.state.splits;
    return { done: s.filter((x) => x.now.status === "done" || x.now.status === "skipped").length, total: s.length };
  }

  // --- the workbench's view --------------------------------------------------------

  /** What happens after step `at`: the next split's step, or a peek at the simulation. */
  private nextAfter(at: number): ExecState["next"] {
    for (let i = at + 1; i < this.events.length; i++) {
      const e = this.events[i];
      if (e && e.kind === "process") return { node: e.node, kind: "split", label: this.units.find((u) => u.seq === e.seq)?.label ?? "", refs: e.refs };
    }
    const a = this.loop.peek();
    if (!a) return null;
    if (a.kind === "deliver") return { node: null, kind: "event", label: describeMessage(a.event), refs: {} };
    const s = a.unit.work.assigned.split;
    return { node: this.nodeOf(a.unit.worker.id), kind: "split", label: s.label, refs: { pipeline: a.unit.work.pipeline.index, split: s.id } };
  }

  /** Why a pending split was blocked right after step `at` (the coordinator's rule,
   * on the state as it was then). */
  private blockedAt(s: SplitState, at: number): string | null {
    const qs = this.coordinator.state;
    const x = s.split;
    const p = this.plan.pipelines[x.pipeline]!;
    if (x.kind === "buffer") {
      const b = qs.buffers[x.buffer]!;
      for (const o of x.outputs) {
        const st = b.outputs.get(outputKey(o))?.h.after(at)?.status;
        if (st !== "available") return `output (split ${o.split}, #${o.partition}) of B${x.buffer} is ${st ?? "missing"}`;
      }
    }
    for (const op of p.chain) {
      for (const wi of op.wholeInputs()) {
        const part = wi.per === "all" ? 0 : (x.partition ?? 0);
        if (qs.pipelines[wi.buffer.producer]!.h.after(at)?.status !== "done") return `${wi.buffer.name} is being made again`;
        for (const o of qs.buffers[wi.buffer.index]!.ofPartition(part)) {
          const st = o.h.after(at)?.status;
          if (st !== undefined && st !== "available") return `output (split ${o.split}, #${part}) of ${wi.buffer.name}, read whole, is ${st}`;
        }
      }
    }
    return null;
  }

  state(at = this.events.length - 1): ExecState {
    at = Math.max(0, Math.min(at, this.events.length - 1));
    const qs = this.coordinator.state;
    const ev = this.events[at];
    if (!ev) throw internal("an execution always has its first step");
    const frames = this.history.framesAt(at);
    const nodes = this.history.nodesAt(at);
    const workers = frames.flatMap((f) => f.engine).sort((a, b) => a.worker - b.worker);
    const done = this.events.slice(0, at + 1).some((e) => e.kind === "done");
    const failed = qs.failed && qs.failed.seq <= at ? { unit: qs.failed.unit, error: qs.failed.error } : null;
    const units = this.units.filter((u) => u.seq <= at);
    const ownersAt = (partitioning: number) => qs.owners.get(partitioning)?.after(at) ?? {};
    const splits = qs.splits.filter((s) => s.h.since <= at).map((s) => {
      const i = s.h.after(at)!;
      const x = s.split;
      // the worker ran it, and its SplitDone is on the way
      const ran = i.status === "queued" && units.some((u) => u.split === x.id && u.attempt === i.attempt && u.worker === i.worker && !u.failed);
      return {
        id: x.id, pipeline: x.pipeline, kind: x.kind, label: x.label, partition: x.partition,
        part: x.kind === "buffer" ? x.part : 0, parts: x.kind === "buffer" ? x.parts : 1, buffer: x.kind === "buffer" ? x.buffer : null,
        rows: x.rows, bytes: x.bytes, status: i.status, blocked: i.status === "pending" ? this.blockedAt(s, at) : null, ran,
        worker: i.worker, attempt: i.attempt, reason: i.reason,
        reads: x.kind === "buffer" ? x.outputs.map((o) => [o.split, o.partition]) : [],
      };
    });
    const pipelines = this.plan.pipelines.map((p) => {
      const ps = qs.pipelines[p.index]!;
      const i = ps.h.after(at)!;
      const ss = splits.filter((s) => s.pipeline === p.index);
      const count = (st: string) => ss.filter((s) => s.status === st).length;
      const r = p.source.reading();
      const out = p.sink.writes();
      const pu = units.filter((u) => u.pipeline === p.index && u.report);
      return {
        index: p.index, label: p.label(), depends_on: p.dependsOn, status: i.status, ready_ms: msOf(i.readyAt), start_ms: msOf(i.start), end_ms: msOf(i.end),
        completions: i.completions, reads: r.kind, whole: r.kind === "buffer" && r.whole, input: r.kind === "buffer" ? r.buffer.index : null,
        partitioning: r.kind === "buffer" ? r.buffer.partitioning : null, owners: r.kind === "buffer" ? ownersAt(r.buffer.partitioning) : {},
        writes: out?.index ?? null, builds: p.chain.flatMap((op) => op.wholeInputs().map((wi) => ({ buffer: wi.buffer.index, per: wi.per }))),
        root: p === this.plan.root,
        skipped_files: i.status === "waiting" ? [] : ps.skipped,
        splits: {
          total: ss.length, pending: count("pending"), blocked: ss.filter((s) => s.blocked).length, queued: count("queued"), done: count("done"),
          skipped: count("skipped"), failed: count("failed"), again: ss.filter((s) => s.attempt > 1).length,
        },
        ops: p.chain.map((op, j) => {
          const o = i.ops[j]!;
          const states = pu.slice(-50).map((u) => u.report!.ops[j]!.state);
          return {
            id: op.id, label: op.label(), state: toJson({ ...op.describe(), ...merge(states) }),
            node: op.planNode ? (this.planIds.get(op.planNode) ?? null) : null,
            reads: op.reads().map((x) => x.index), writes: j === p.chain.length - 1 ? (p.sink.writes()?.index ?? null) : null,
            role: j === 0 ? "source" : j === p.chain.length - 1 ? "sink" : "operator",
            metrics: {
              batches_in: o.batchesIn, rows_in: o.rowsIn, batches_out: o.batchesOut, rows_out: o.rowsOut, bytes_in: o.bytesIn, bytes_out: o.bytesOut,
              runs: o.runs, finished: i.status === "done", time_ms: Object.fromEntries(CATEGORIES.map((c) => [c, o.time[c] / 1e6])),
            },
          };
        }),
      };
    });
    const buffers = this.plan.buffers.map((b) => {
      const bs = qs.buffers[b.index]!;
      const outputs = [...bs.outputs.values()].filter((o) => o.h.since <= at).map((o) => {
        const i = o.h.after(at)!;
        return { split: o.split, partition: o.partition, worker: i.worker, rows: i.rows, bytes: i.bytes, pieces: i.pieces.length, status: i.status, attempt: i.attempt, new: o.h.since === at };
      }).sort((x, y) => x.partition - y.partition || x.split - y.split);
      return {
        index: b.index, name: b.name, mode: b.mode, label: b.label, partitions: b.n, partitioning: b.partitioning, producer: b.producer, consumers: b.consumers,
        status: bs.h.after(at) ?? "empty", enough: b.enough, owners: ownersAt(b.partitioning),
        rows: outputs.filter((o) => o.status === "available").reduce((a, o) => a + o.rows, 0),
        outputs,
      };
    });
    const elapsed = this.history.elapsedAt(at);
    return {
      engine: "kostka", at, events: this.events.length, event: ev, done, failed,
      units_run: units.length, elapsed_ms: elapsed, next: done || failed ? null : this.nextAfter(at),
      cluster: this.cluster.config, settings: { ...this.plan.settings, workersPerNode: this.workersPerNode }, queue_depth: this.coordinator.settings.queueDepth,
      pipelines, splits,
      units: units.map((u) => ({
        id: u.id, node: this.nodeOf(u.worker), thread: u.thread, group: `P${u.pipeline}`, pipeline: u.pipeline, worker: u.worker, split: u.split, attempt: u.attempt, label: u.label, seq: u.seq, failed: u.failed,
        start_ms: u.start / 1e6, end_ms: u.end / 1e6,
        time_ms: Object.fromEntries(CATEGORIES.map((c) => [c, (u.report?.time[c] ?? 0) / 1e6])),
        segments: (u.report?.segments ?? []).map(([k, a, b]) => [k, a / 1e6, b / 1e6] as const),
        ops: (u.report?.ops ?? []).map((o) => ({ rows_in: o.rowsIn, rows_out: o.rowsOut, cpu_ms: o.time.cpu / 1e6, io_ms: (o.time.storage + o.time.network + o.time.spill_read + o.time.spill_write) / 1e6, notes: o.notes })),
      })),
      nodes, workers, buffers,
      filters: this.plan.filters.map((rf) => {
        const f = qs.filters[rf.id]!;
        const merged = f.merged.after(at) ?? null;
        return { id: rf.id, label: rf.label, producer: rf.producer, consumer: rf.consumer, keys: merged?.keys.length ?? null, range: merged && merged.lo !== null ? [merged.lo, merged.hi] : null };
      }),
      log: this.events.slice(Math.max(0, at - 199), at + 1).map((e) => [e.ms, e.text, e.kind, e.seq]),
      result_rows: qs.results.filter((r) => r.seq <= at).reduce((a, r) => a + r.rows.length, 0),
    };
  }
}

/** Instance states of one operator over its splits, as one: numbers summed, lists
 * joined (up to 20), anything else from the first split that has it. */
function merge(states: readonly Record<string, unknown>[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of states) {
    for (const [k, v] of Object.entries(s)) {
      const cur = out[k];
      if (typeof v === "number" && (typeof cur === "number" || cur === undefined)) out[k] = ((cur as number | undefined) ?? 0) + v;
      else if (Array.isArray(v) && v.every((x) => typeof x === "number") && Array.isArray(cur) && cur.length === v.length && cur.every((x) => typeof x === "number")) out[k] = cur.map((x: number, i: number) => x + (v[i] as number));
      else if (Array.isArray(v)) out[k] = [...((cur as unknown[] | undefined) ?? []), ...v].slice(0, 20);
      else if (typeof v === "boolean") out[k] = (cur as boolean | undefined) || v;
      else if (cur === undefined) out[k] = v;
    }
  }
  return out;
}
