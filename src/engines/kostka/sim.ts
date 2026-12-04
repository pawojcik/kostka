// kostka's engine on the simulated cluster: the coordinator and workers (the domain)
// wired to the shared infrastructure (cluster/). This file is the adapter between
// them; it decides nothing about the query.
//
// - Nodes: the cluster (cluster/cluster.ts) is built before the engine starts, and
//   given to it. It places one worker on each node: worker n is on node n. The worker
//   has a thread per core of its node (cluster/thread.ts), and runs up to one split
//   on each: when a thread is free, the worker's oldest queued split starts on the
//   thread free first. A split waits for the node's cores, network and disk only
//   when they are busy. The worker may hold the node's whole memory (its share), and
//   keeps its pieces in the node's block store. It holds at most 2 × cores splits
//   (one running and one next per core): the limit the coordinator keeps.
// - Prefetch: the worker has one more thread on its node, its prefetch lane. When
//   it is free, the worker reads ahead the input of its oldest queued split not
//   prefetched yet (a PrefetchRun: storage, network and disk, no CPU), while the
//   threads of its cores compute. On a tie, a split that can start on a core goes
//   first: a split that starts at once needs no prefetch. A prefetch makes no step
//   of its own (it sends no message); the next step shows what it did on the node.
// - Transport and executor: the shared event loop (cluster/loop.ts). Commands reach
//   their worker at once; a worker's events go through the loop's queue, so the
//   coordinator handles them in the order they happened. A split runs atomically,
//   laid out on its worker's thread by its RunContext.
// - Data plane: a worker reads a piece (a block) from the node holding it: the node
//   of the worker that wrote it. A piece on its own node is a local read, with no
//   network.
// - Failures: `stopNode(n)` stops node n just before the next thing happens. The
//   events its worker sent that were not delivered yet are lost with it, its pieces
//   are gone (reading one fails with PieceLostError), and the coordinator gets a
//   WorkerGone for the worker on the node.
//
// It also keeps the history (cluster/loop.ts's History): every message, grouped into
// steps (a coordinator decision with the event it handled and the commands it sent;
// a split a worker ran with the event it sent), and, after each, every node's frame
// and the frame of its worker. The coordinator's QueryState keeps its own history,
// so `state(at)` puts the two together. In the state, `nodes` are the machines only,
// and `workers` are kostka's workers, each with the node it is on and the splits
// running on its cores at the time of the step.
//
// Beside each step's text, it keeps the step's commands and events as the values they
// were (the same objects, by reference), lost events included; which node stopped
// before which step; and, at each stop, the copies the other workers' queued splits
// held of the pieces on it, read before the stop. trace.ts reads them to export the
// run in the model's terms (tla/). Every event the coordinator takes makes a step
// (asserted): none is dropped from the history, so none is missing from a trace.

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
import { WorkerNode, copyUsable, type QueuedCopy, type SplitHooks, type Work } from "./worker/worker.ts";
import { PrefetchRun, RunContext, timed, timedSource } from "./unit-context.ts";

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
  readonly dir: LoggedMessage["dir"];
  readonly message: Message;
}

/** A node stopped just before step `before` (the WorkerGone of its worker). */
export interface NodeStop {
  readonly node: number;
  readonly before: number;
  /** When it stopped (ns). */
  readonly at: number;
  /** The pieces on it that the queued splits of the other workers read, each with
   * the copy their prefetch had read before the stop (null if none). */
  readonly copies: readonly StopCopy[];
}

/** A piece on a stopped node that a queued split of another worker reads, and the
 * copy of it the worker held at the stop, read before it (null if none). The copy is
 * the worker's own object, not a snapshot: its `dropped` says if the worker dropped
 * it later, to make room (trace.ts's `copiesAt` reads that). */
export interface StopCopy extends QueuedCopy {
  readonly worker: number;
}

/** A message of the step being made: its line in the log, and its value. */
interface Noted {
  readonly logged: LoggedMessage;
  readonly sent: SentMessage;
}

/** What a worker could start: a split, on the thread of its cores that is free
 * first, or the prefetch of a queued split's input, on its prefetch thread. */
interface QueuedSplit extends Runnable {
  readonly kind: "split" | "prefetch";
  readonly worker: WorkerNode;
  readonly work: Work;
}

/** A prefetch a worker ran: the input of a queued split, read ahead on its
 * prefetch thread. */
export interface PrefetchRecord {
  readonly id: number;
  readonly pipeline: number;
  readonly worker: number;
  /** Its worker's prefetch thread, by its number on the node (after its cores). */
  readonly thread: number;
  readonly split: number;
  readonly attempt: number;
  readonly label: string;
  readonly start: number;
  readonly end: number;
  readonly time: UnitReport["time"];
  readonly segments: UnitReport["segments"];
  /** The step it shows from: the next one recorded after it ran. */
  readonly seq: number;
}

/** A worker as kostka's views show it: its queues and cache, and the node it is on. */
export type WorkerFrame = ReturnType<WorkerNode["state"]> & {
  readonly node: number;
  /** Its threads, one per core of its node: thread c is its lane c on the
   * timeline. Its prefetch thread comes after them: thread `cores`. */
  readonly cores: number;
  /** "gone" once its node is. */
  readonly status: "up" | "gone";
};

/** A split running on a worker's core at the time of a step. */
export interface RunningSplit {
  /** The thread it runs on: one per core. */
  readonly core: number;
  readonly pipeline: number;
  readonly split: number;
  readonly attempt: number;
  readonly start_ms: number;
  readonly end_ms: number;
}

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
  /** One on each node: worker n on node n. */
  readonly workers: WorkerNode[];
  /** Each worker's threads, one per core: `threads[w]` run worker w's splits. */
  private readonly threads: readonly (readonly Thread[])[];
  /** Each worker's prefetch thread: `ahead[w]` reads ahead for worker w's queued
   * splits. */
  private readonly ahead: readonly Thread[];
  readonly prefetches: PrefetchRecord[] = [];
  /** Units laid out so far, splits and prefetches: the next one's id. */
  private unitIds = 0;
  /** The nodes prefetches changed since the last step: the next step records them. */
  private readonly prefetched = new Set<number>();
  /** The thread the split about to run starts on (runUnit sets it; the worker's
   * port `begin` takes it). */
  private starting: Thread | null = null;
  /** The loop's time now (ns): when the thing being done happens. */
  private now = 0;
  /** The loop's time at each step (ns), by step: `times[seq]`. */
  private readonly times: number[] = [];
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

  /** One worker on each of the cluster's nodes, with a thread per core. */
  constructor(plan: PhysicalPlan, cluster: Cluster, planIds: ReadonlyMap<PlanNode, number>) {
    this.plan = plan;
    this.cluster = cluster;
    this.planIds = planIds;
    const config = cluster.config;
    this.plane = cluster.plane;
    this.threads = cluster.nodes.map((n) => Array.from({ length: config.cores }, () => cluster.thread(n.id)));
    // started after the cores' threads: thread `cores` of each node
    this.ahead = cluster.nodes.map((n) => cluster.thread(n.id));
    const nodeOf = (w: number) => this.nodeOf(w);
    const measured = config.cpu === "measured";
    const ports = {
      begin: (w: WorkerNode, work: Work, hooks: SplitHooks, start: number) => {
        const t = this.starting;
        this.starting = null;
        if (!t || t.node.id !== this.nodeOf(w.id)) throw internal(`W${w.id} began split ${work.assigned.split.id} with no thread of its own to run it on`);
        return new RunContext(t.begin(start), w.id, nodeOf, work, hooks, config.batchRows, config.cpu, this.plane);
      },
      prefetch: (w: WorkerNode, work: Work, start: number) => {
        const t = this.starting;
        this.starting = null;
        if (!t || t !== this.ahead[w.id]) throw internal(`W${w.id} prefetched for split ${work.assigned.split.id} on a thread that is not its prefetch thread`);
        return new PrefetchRun(t.begin(start), w.id, nodeOf, this.plane);
      },
      instrument: measured ? timed : (_: unknown, i: OperatorInstance) => i,
      instrumentSource: measured ? timedSource : (_: unknown, i: SourceInstance) => i,
    };
    // worker n on node n, which it has to itself: the node's memory is its share.
    // It holds at most 2 splits per core of its node: one running and one next.
    const maxSplits = 2 * config.cores;
    this.workers = cluster.nodes.map((node) =>
      new WorkerNode(node.id, plan, ports, { memory: node.memory, disk: node.diskSpace, blocks: node.blocks }, node.memory.capacity, maxSplits));
    this.loop = new EventLoop(cluster, {
      deliver: (event, at) => {
        this.now = at;
        this.handling = { event, at, extra: [] };
        this.coordinator.on(event, at);
        this.handled();
      },
      // the oldest split of each worker, on its thread that is free first: the next
      // split to start when a core is free; then each worker's next prefetch, on its
      // prefetch thread (offered last, so a split that can start at once goes first)
      runnable: () => [
        ...this.workers.flatMap((w): QueuedSplit[] => {
          const work = w.next();
          return work ? [{ kind: "split", thread: this.freeFirst(w.id), arrived: work.at, worker: w, work }] : [];
        }),
        ...this.workers.flatMap((w): QueuedSplit[] => {
          const work = w.nextPrefetch();
          const t = this.ahead[w.id];
          if (!t) throw internal(`W${w.id} has no prefetch thread`);
          return work ? [{ kind: "prefetch", thread: t, arrived: work.at, worker: w, work }] : [];
        }),
      ],
      run: (u, start) => {
        this.now = start;
        return u.kind === "split" ? this.runUnit(u.worker, u.work, u.thread, start) : Promise.resolve(this.runPrefetch(u.worker, u.work, u.thread, start));
      },
    });
    this.history = new History(cluster.nodes, (n) => [this.frameOf(this.workerOf(n.id))]);
    this.coordinator = new Coordinator(plan, { workers: this.workers.length, splitRows: config.splitRows, queueDepth: maxSplits }, {
      decide: (d, now) => this.decided(d, now),
      seq: () => this.events.length,
    });
    this.coordinator.start(0);
  }

  get events(): readonly ExecEvent[] {
    return this.history.steps;
  }

  /** Worker `worker`'s thread that is free first (the lowest on a tie). */
  private freeFirst(worker: number): Thread {
    const ts = this.threads[worker];
    if (!ts) throw internal(`there is no worker W${worker}`);
    let best: Thread | null = null;
    for (const t of ts) if (!best || t.clock < best.clock) best = t;
    if (!best) throw internal(`W${worker} has no threads`);
    return best;
  }

  private workerOf(i: number): WorkerNode {
    const w = this.workers[i];
    if (!w) throw internal(`there is no worker W${i}`);
    return w;
  }

  /** The node worker `w` is on: node w. */
  nodeOf(w: number): number {
    return this.workerOf(w).id;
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
   * messages (lost events included). */
  messagesAt(seq: number): readonly SentMessage[] {
    const s = this.sent[seq];
    if (!s) throw internal(`there is no step ${seq}`);
    return s;
  }

  /** The nodes stopped so far, in order. */
  get stops(): readonly NodeStop[] {
    return this.nodeStops;
  }

  /** After the coordinator took an event: it must have made a step of it (its first
   * decision logs the event and clears `handling`). An event that changed nothing
   * (an old attempt's, a gone worker's) would be missing from the history and from
   * a trace; today's code never delivers one. */
  private handled(): void {
    const h = this.handling;
    this.handling = null;
    if (h) throw internal(`the coordinator took ${describeMessage(h.event)} and made no step of it: the history and the trace would miss it`);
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
    for (const n of this.prefetched) touched.add(n);
    this.prefetched.clear();
    const s = this.history.record({ ms: now / 1e6, kind, text, node: r.worker === undefined ? null : this.nodeOf(r.worker), refs: refsOf(r), messages: messages.map((m) => m.logged) }, touched);
    this.sent.push(messages.map((m) => m.sent));
    this.times.push(this.now);
    if (this.sent.length !== s.seq + 1 || this.times.length !== s.seq + 1) throw internal(`step ${s.seq} has the values of ${this.sent.length} steps and the times of ${this.times.length}`);
  }

  private frameOf(w: WorkerNode): WorkerFrame {
    return { ...w.state(), node: this.nodeOf(w.id), cores: this.cluster.config.cores, status: w.gone ? "gone" : "up" };
  }

  // --- the executor ---------------------------------------------------------------

  private async runUnit(w: WorkerNode, work: Work, thread: Thread, start: number): Promise<void> {
    await w.prepare(work);
    if (this.starting) throw internal(`a split is already starting on thread ${this.starting.id} of node ${this.starting.node.id}`);
    this.starting = thread;
    const { end, error } = w.run(work, start);
    if (this.starting) throw internal(`W${w.id} ran split ${work.assigned.split.id} without beginning it on thread ${thread.id}`);
    const msgs: Noted[] = [];
    const out = this.drain(w, msgs);
    const s = work.assigned.split;
    const done = out.find((e): e is Extract<WorkerEvent, { type: "SplitDone" }> => e.type === "SplitDone");
    const failed = out.find((e): e is Extract<WorkerEvent, { type: "SplitFailed" }> => e.type === "SplitFailed");
    this.units.push({
      id: this.unitIds++, pipeline: work.pipeline.index, worker: w.id, thread: thread.id, split: s.id, attempt: work.assigned.attempt, label: s.label,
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
    this.record("process", text, end, refs, msgs, new Set([this.nodeOf(w.id), ...(thread.last?.peers ?? [])]));
    if (error) this.error = error;
  }

  /** Reads ahead the input of queued split `work` of worker `w`, on its prefetch
   * thread from `start`. It makes no step: the nodes it changed (its own, and those
   * it read pieces from) are recorded with the next step. */
  private runPrefetch(w: WorkerNode, work: Work, thread: Thread, start: number): void {
    if (this.starting) throw internal(`a split is already starting on thread ${this.starting.id} of node ${this.starting.node.id}`);
    this.starting = thread;
    w.prefetch(work, start);
    if (this.starting) throw internal(`W${w.id} prefetched for split ${work.assigned.split.id} without beginning it on thread ${thread.id}`);
    const t = thread.last;
    if (!t) throw internal(`W${w.id}'s prefetch thread ran a prefetch and has no timing of it`);
    const s = work.assigned.split;
    this.prefetches.push({
      id: this.unitIds++, pipeline: work.pipeline.index, worker: w.id, thread: thread.id, split: s.id, attempt: work.assigned.attempt, label: s.label,
      start: t.start, end: t.end, time: t.time, segments: t.segments, seq: this.events.length,
    });
    this.prefetched.add(this.nodeOf(w.id));
    for (const p of t.peers) this.prefetched.add(p);
  }

  /** A failure: node `n` (and its worker) stops just before the next thing happens.
   * Throws the cluster's RangeError if there is no node `n`, or it is gone
   * already. */
  stopNode(n: number): void {
    if (this.done || this.coordinator.state.failed) throw new ExecutionError("the query is over");
    const last = this.events[this.events.length - 1];
    const { at, lost } = this.loop.stop(n, last ? last.ms * 1e6 : 0);
    this.now = at;
    const w = this.workerOf(n);
    // which reads of its pieces the other workers' queued splits will find a copy for
    const copies = this.workers.filter((v) => v !== w && !v.gone).flatMap((v) => v.copiesOf(w.id).map((c): StopCopy => ({
      ...c, worker: v.id, copy: c.copy && copyUsable(c.copy, at) ? c.copy : null,
    })));
    w.gone = true;
    // what it sent and was not delivered is lost with the node
    const extra = lost.map((q): Noted => ({ logged: { ...this.log(q.event, "lost", q.at), text: `lost with node ${n}: ${describeMessage(q.event)}` }, sent: { dir: "lost", message: q.event } }));
    this.nodeStops.push({ node: n, before: this.events.length, at, copies });
    const event: CoordinatorEvent = { type: "WorkerGone", worker: w.id };
    this.handling = { event, at, extra };
    this.coordinator.on(event, at);
    this.handled();
  }

  /** The node worker `w` is on stops, with the worker. */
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
      if (a.kind === "unit" && a.unit.kind === "split") {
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
    return { node: this.nodeOf(a.unit.worker.id), kind: a.unit.kind, label: a.unit.kind === "prefetch" ? `prefetch for ${s.label}` : s.label, refs: { pipeline: a.unit.work.pipeline.index, split: s.id } };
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
    const done = this.events.slice(0, at + 1).some((e) => e.kind === "done");
    const failed = qs.failed && qs.failed.seq <= at ? { unit: qs.failed.unit, error: qs.failed.error } : null;
    const units = this.units.filter((u) => u.seq <= at);
    const now = this.times[at];
    if (now === undefined) throw internal(`step ${at} has no time`);
    // the splits running on each worker's cores at the time of the step (when it
    // happened: a split's start for a process step, though its `ms` is the end). A
    // split is laid out when it starts, so every split that started before then is
    // in `units`; one that starts at the same instant, in a later step, shows from
    // its own step on
    const running = (w: number): RunningSplit[] => units.filter((u) => u.worker === w && u.start <= now && now < u.end)
      .map((u) => ({ core: u.thread, pipeline: u.pipeline, split: u.split, attempt: u.attempt, start_ms: u.start / 1e6, end_ms: u.end / 1e6 }))
      .sort((a, b) => a.core - b.core);
    // a queued split's prefetch is reading while its end is later than the step
    const workers = frames.flatMap((f) => f.engine).sort((a, b) => a.worker - b.worker)
      .map((w) => ({
        ...w, running: w.status === "gone" ? [] : running(w.worker),
        queued: w.queued.map((q) => ({ ...q, splits: q.splits.map((s) => ({ ...s, prefetch: s.prefetch && { ...s.prefetch, reading: s.prefetch.end_ms * 1e6 > now } })) })),
      }));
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
      cluster: this.cluster.config, settings: this.plan.settings, queue_depth: this.coordinator.settings.queueDepth,
      pipelines, splits,
      units: [
        ...units.map((u) => ({
          id: u.id, node: this.nodeOf(u.worker), thread: u.thread, group: `P${u.pipeline}`, pipeline: u.pipeline, worker: u.worker, split: u.split, attempt: u.attempt, label: u.label, seq: u.seq, failed: u.failed,
          prefetch: false, start_ms: u.start / 1e6, end_ms: u.end / 1e6,
          time_ms: Object.fromEntries(CATEGORIES.map((c) => [c, (u.report?.time[c] ?? 0) / 1e6])),
          segments: (u.report?.segments ?? []).map(([k, a, b]) => [k, a / 1e6, b / 1e6] as const),
          ops: (u.report?.ops ?? []).map((o) => ({ rows_in: o.rowsIn, rows_out: o.rowsOut, cpu_ms: o.time.cpu / 1e6, io_ms: (o.time.storage + o.time.network + o.time.spill_read + o.time.spill_write) / 1e6, notes: o.notes })),
        })),
        // the prefetches, on each worker's prefetch thread: in no pipeline's group
        ...this.prefetches.filter((p) => p.seq <= at).map((p) => ({
          id: p.id, node: this.nodeOf(p.worker), thread: p.thread, group: "prefetch", pipeline: p.pipeline, worker: p.worker, split: p.split, attempt: p.attempt, label: p.label, seq: p.seq, failed: null,
          prefetch: true, start_ms: p.start / 1e6, end_ms: p.end / 1e6,
          time_ms: Object.fromEntries(CATEGORIES.map((c) => [c, p.time[c] / 1e6])),
          segments: p.segments.map(([k, a, b]) => [k, a / 1e6, b / 1e6] as const),
          ops: [],
        })),
      ],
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
