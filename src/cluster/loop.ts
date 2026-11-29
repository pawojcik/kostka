// The discrete-event loop every engine runs on, and the history it keeps.
// Infrastructure: it knows nothing of what the engine's scheduler decides or what
// its units compute.
//
// - Transport: events (from a node's unit, or from the infrastructure) go through a
//   queue ordered by simulated time; the engine's scheduler gets them in the order
//   they happened. Commands reach their node at once (the engine delivers them).
// - Running units: each thread of each node runs one unit at a time (cluster/thread.ts). A
//   unit can start at the later of its thread's clock and the time it arrived. The
//   loop always does the earliest thing that can happen: delivering an event or
//   starting a unit, an event first on a tie, and on a tie between units the first
//   the engine offers. So nothing is booked before the time of the thing it does,
//   and every node's resources forget what ended before it.
// - Failures: `stop(node)` stops a node of the cluster (cluster.ts) just before the
//   next thing happens; the events it sent that were not delivered yet are lost with
//   it.
//
// The history is a list of steps: a scheduler's decision, or a unit run. Each step
// keeps its messages and, for every node right after it, two frames: the machine's
// (node.ts) and the engine's view of what runs on it. A node the step did not touch
// shares its frames with the step before. The history tells every node which step it
// is recording, so that a node's metrics know the step of each thing they record;
// `nodesAt(at)` adds them to the nodes' frames, the same for every engine.

import { internal } from "../core/errors.ts";
import type { Cluster } from "./cluster.ts";
import { METRIC_BUCKETS } from "./metrics.ts";
import type { Node, NodeFrame, NodeStatusFrame } from "./node.ts";
import type { Thread } from "./thread.ts";

/** One message of a step: a command or an event, as the log shows it. */
export interface LoggedMessage {
  /** "lost": an event a node sent that was never delivered (it was gone). */
  readonly dir: "command" | "event" | "lost";
  readonly type: string;
  /** Who sent it ("simulation", or a name in the engine's words). */
  readonly from: string;
  readonly to: string;
  readonly ms: number;
  readonly text: string;
}

/** A step of the history. */
export interface Step {
  readonly seq: number;
  /** Simulated time, ms. */
  readonly ms: number;
  /** The engine's kind of step ("process", "assign"). */
  readonly kind: string;
  readonly text: string;
  /** The node it happened on, or null for the scheduler. */
  readonly node: number | null;
  /** What it is about, as numbers named in the engine's terms. */
  readonly refs: Readonly<Record<string, number>>;
  readonly messages: readonly LoggedMessage[];
}

/** A unit a thread could start: which thread, and when it arrived. */
export interface Runnable {
  readonly thread: Thread;
  /** Simulated ns. */
  readonly arrived: number;
}

/** What the loop needs of an engine. */
export interface LoopPorts<E, R extends Runnable> {
  /** The scheduler handles an event that happened at `at`. */
  deliver(event: E, at: number): void;
  /** The units that could start, at most one per thread, in the order to prefer on
   * a tie. */
  runnable(): readonly R[];
  /** Runs a unit from `start` (on its thread). */
  run(unit: R, start: number): Promise<void>;
}

/** The next thing that can happen. */
export type Action<E, R extends Runnable> =
  | { readonly kind: "deliver"; readonly at: number; readonly event: E }
  | { readonly kind: "unit"; readonly at: number; readonly unit: R };

interface Queued<E> {
  readonly at: number;
  readonly n: number;
  readonly from: number | null;
  readonly event: E;
}

export class EventLoop<E, R extends Runnable> {
  readonly cluster: Cluster;
  private readonly ports: LoopPorts<E, R>;
  private readonly queue: Queued<E>[] = [];
  private sent = 0;

  constructor(cluster: Cluster, ports: LoopPorts<E, R>) {
    this.cluster = cluster;
    this.ports = ports;
  }

  get nodes(): readonly Node[] {
    return this.cluster.nodes;
  }

  /** Queues an event that happened at `at`, sent by node `from` (null: by the
   * infrastructure), for the scheduler. */
  send(at: number, from: number | null, event: E): void {
    this.queue.push({ at, n: this.sent++, from, event });
    this.queue.sort((a, b) => a.at - b.at || a.n - b.n);
  }

  /** The earliest thing that can happen, without doing it. */
  peek(): Action<E, R> | null {
    let unit: { kind: "unit"; at: number; unit: R } | null = null;
    for (const r of this.ports.runnable()) {
      const node = r.thread.node;
      if (this.nodes[node.id] !== node) throw internal(`thread ${r.thread.id} is on a node that is not in the loop`);
      if (!node.up) continue;
      const at = Math.max(r.thread.clock, r.arrived);
      if (!unit || at < unit.at) unit = { kind: "unit", at, unit: r };
    }
    const d = this.queue[0];
    if (d && (!unit || d.at <= unit.at)) return { kind: "deliver", at: d.at, event: d.event };
    return unit;
  }

  /** Does the earliest thing that can happen. False when nothing can. */
  async advance(): Promise<boolean> {
    const a = this.peek();
    if (!a) return false;
    for (const node of this.nodes) node.forget(a.at);
    if (a.kind === "deliver") {
      this.queue.shift();
      this.ports.deliver(a.event, a.at);
    } else await this.ports.run(a.unit, a.at);
    return true;
  }

  /** Stops node `n` just before the next thing happens (or at `idle` if nothing can);
   * returns when that is, and the events it sent that are lost with it. Throws the
   * cluster's RangeError if there is no node `n` or it is gone already. */
  stop(n: number, idle: number): { at: number; lost: { at: number; event: E }[] } {
    const next = this.peek();
    const at = next ? next.at : idle;
    this.cluster.stop(n, at);
    const lost: { at: number; event: E }[] = [];
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const q = this.queue[i];
      if (!q || q.from !== n) continue;
      this.queue.splice(i, 1);
      lost.unshift({ at: q.at, event: q.event });
    }
    return { at, lost };
  }

  /** When the busiest node is free again, in simulated ns. */
  get elapsed(): number {
    return Math.max(0, ...this.nodes.map((m) => m.clock));
  }

  /** The event the scheduler gets next, if any. */
  nextEvent(): E | null {
    return this.queue[0]?.event ?? null;
  }
}

/** A node right after a step: the machine's frame, and the engine's own view of what
 * runs on it (`E`, whatever the engine keeps of its runners on the node). */
export interface NodeSnapshot<E> {
  readonly node: NodeStatusFrame;
  readonly engine: E;
}

/** The steps so far, with every node's snapshot right after each. */
export class History<E> {
  readonly steps: Step[] = [];
  private readonly frames: (readonly NodeSnapshot<E>[])[] = [];
  private readonly nodes: readonly Node[];
  private readonly engineOf: (node: Node) => E;

  /** `engineOf` gives the engine's view of what runs on a node, as it is now. */
  constructor(nodes: readonly Node[], engineOf: (node: Node) => E) {
    this.nodes = nodes;
    this.engineOf = engineOf;
    for (const node of nodes) node.recording(0);
  }

  /** Records a step; the nodes it `touched`, and any node gone since the last step,
   * get a new snapshot. */
  record(step: Omit<Step, "seq">, touched: ReadonlySet<number>): Step {
    const s: Step = { seq: this.steps.length, ...step };
    this.steps.push(s);
    const prev = this.frames[this.frames.length - 1];
    this.frames.push(this.nodes.map((node, i) => {
      const before = prev?.[i];
      return !before || touched.has(i) || (before.node.status === "up" && !node.up) ? { node: node.frame(), engine: this.engineOf(node) } : before;
    }));
    // what happens from now on belongs to the next step
    for (const node of this.nodes) node.recording(this.steps.length);
    return s;
  }

  /** Every node's snapshot right after step `at`. */
  framesAt(at: number): readonly NodeSnapshot<E>[] {
    const f = this.frames[at];
    if (!f) throw internal(`there is no step ${at}`);
    return f;
  }

  /** The simulated time right after step `at`, in ms: the step's own time, or the
   * latest thread's clock then if that is later. */
  elapsedAt(at: number): number {
    const step = this.steps[at];
    if (!step) throw internal(`there is no step ${at}`);
    return Math.max(step.ms, ...this.framesAt(at).map((f) => f.node.clock_ms));
  }

  /** Every node's frame right after step `at`, with its metrics then: METRIC_BUCKETS
   * spans from 0 to the elapsed time, the same spans for every node. */
  nodesAt(at: number): readonly NodeFrame[] {
    const until = this.elapsedAt(at) * 1e6;
    return this.framesAt(at).map((f, i) => {
      const node = this.nodes[i];
      if (!node) throw internal(`the history has a frame of node ${i}, which it was not given`);
      return { ...f.node, metrics: node.metrics(at, METRIC_BUCKETS, until) };
    });
  }
}
