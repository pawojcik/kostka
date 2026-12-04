// The trace of a kostka run, in the terms of the protocol's model
// (tla/KostkaProtocol.tla): what trace validation checks against the model.
//
// `exportTrace(execution)` is a pure function over a SimExecution (a finished run, or
// one stopped part way). It returns plain data, so that it can be written out as JSON
// or as a TLA+ module:
//
// - the plan's shape, as the model's constants: the workers and the node each is on,
//   the pipelines (what each depends on, reads, reads whole and writes, and whether a
//   runtime filter may rule out its files), the buffers (mode, partitions,
//   partitioning, producer, consumers, enough), the cores of a node and the queue
//   depth;
// - the file tokens: one per file split a scan made, named by that split (`f3` for
//   split 3), so a file a runtime filter ruled out has no token; the scan names it
//   among its skipped files;
// - one record per step of the history, in order: the pipeline it is about, if any;
//   the step's commands and events as values (AddSplits, ReleaseBuffer, SplitDone,
//   SplitFailed, WorkerGone), with no rows, metrics, filter keys or piece sizes; the
//   events lost with a stopped node; the node that stopped just before the step, and
//   the outputs on it that queued splits of other workers had a copy of (prefetched
//   before the stop); the splits made at the step, with what each reads; and the
//   partition owners right after it.
//
// The coordinator and the workers know nothing of it: it reads the simulation's
// history (sim.ts keeps every message as a value) and the coordinator's QueryState
// (each split and owner change remembers its step).

import { internal } from "../../core/errors.ts";
import type { PieceRef } from "./physical/buffer.ts";
import type { Message } from "./protocol.ts";
import type { NodeStop, SentMessage, SimExecution } from "./sim.ts";

/** A worker, and the node it is on (the model has one worker per node, worker w on
 * node w: trace validation refuses a trace where they differ). */
export interface TraceWorker {
  readonly worker: number;
  readonly node: number;
}

/** What a pipeline reads as a stream: files, or a buffer's outputs. */
export type TraceSource =
  | {
      readonly kind: "files";
      /** The file tokens of the splits it made, in order (none before it is ready). */
      readonly tokens: readonly string[];
      /** Every file of the scan, by path, in the plan's order. */
      readonly files: readonly string[];
      /** The files a runtime filter ruled out: no split, no token. */
      readonly skipped: readonly string[];
      /** Whether a runtime filter may rule out some of its files. */
      readonly filtered: boolean;
    }
  | {
      readonly kind: "buffer";
      readonly buffer: number;
      /** One split per partition: it reads each partition whole. */
      readonly whole: boolean;
      /** Partitions that get a split even when empty. */
      readonly always: readonly number[];
    };

export interface TracePipeline {
  readonly pipeline: number;
  readonly dependsOn: readonly number[];
  readonly source: TraceSource;
  /** The buffers it reads whole (build sides): per partition, or all of them. */
  readonly wholeInputs: readonly { readonly buffer: number; readonly per: "partition" | "all" }[];
  /** The buffer it writes, or null for the result. */
  readonly sink: number | null;
}

export interface TraceBuffer {
  readonly buffer: number;
  readonly mode: "shuffle" | "broadcast" | "gather";
  /** How many partitions it has. */
  readonly n: number;
  readonly partitioning: number;
  readonly producer: number;
  readonly consumers: readonly number[];
  /** The rows a Limit needs, or null. */
  readonly enough: number | null;
}

export interface TracePlan {
  readonly workers: readonly TraceWorker[];
  readonly pipelines: readonly TracePipeline[];
  readonly buffers: readonly TraceBuffer[];
  /** The cores of each node: the splits a worker runs at once at most. */
  readonly cores: number;
  /** Splits a worker holds at most, of every pipeline together (2 × cores). */
  readonly queueDepth: number;
}

/** A file token: the file a file split reads. */
export interface FileToken {
  readonly token: string;
  readonly pipeline: number;
  readonly split: number;
  readonly path: string;
}

/** A piece, where it is: a PieceRef with no rows or bytes. */
export interface TracePiece {
  readonly id: number;
  readonly buffer: number;
  readonly partition: number;
  readonly worker: number;
  readonly split: number;
}

/** What a split (split, partition) wrote to a buffer. */
export interface TraceOutputRef {
  readonly split: number;
  readonly partition: number;
}

/** A split as AddSplits sends it: its attempt, and where what it reads is now. */
export interface TraceAssigned {
  readonly split: number;
  readonly attempt: number;
  /** The pieces of the outputs it reads as a stream. */
  readonly pieces: readonly TracePiece[];
  /** The buffers it reads whole: the pieces of one partition each. */
  readonly inputs: readonly { readonly buffer: number; readonly partition: number; readonly pieces: readonly TracePiece[] }[];
}

/** A command or an event of protocol.ts, as a value with no rows, metrics or keys. */
export type TraceMessage =
  | {
      readonly type: "AddSplits"; readonly worker: number; readonly pipeline: number;
      readonly splits: readonly TraceAssigned[];
      /** The runtime filters whose keys it carries. */
      readonly filters: readonly number[];
    }
  | { readonly type: "ReleaseBuffer"; readonly worker: number; readonly buffer: number }
  | {
      readonly type: "SplitDone"; readonly worker: number; readonly pipeline: number; readonly split: number; readonly attempt: number;
      /** Every piece it wrote. */
      readonly pieces: readonly TracePiece[];
      /** The partitions it wrote outputs to, in order. */
      readonly partitions: readonly number[];
      /** The runtime filters it reported keys for. */
      readonly filters: readonly number[];
      /** Whether it carried rows of the result. */
      readonly result: boolean;
    }
  | {
      readonly type: "SplitFailed"; readonly worker: number; readonly pipeline: number; readonly split: number; readonly attempt: number;
      readonly error: string; readonly name: string;
      readonly lost: { readonly worker: number; readonly piece: number } | null;
    }
  | { readonly type: "WorkerGone"; readonly worker: number };

/** A message of a step: sent (a command), handled (an event), or lost with its node. */
export interface TraceStepMessage {
  readonly dir: "command" | "event" | "lost";
  readonly message: TraceMessage;
}

/** A split made when its pipeline was ready, with what it reads. */
export type TraceSplit =
  | { readonly kind: "file"; readonly split: number; readonly pipeline: number; readonly token: string; readonly path: string }
  | { readonly kind: "buffer"; readonly split: number; readonly pipeline: number; readonly buffer: number; readonly partition: number; readonly reads: readonly TraceOutputRef[] };

/** A queued split (split, attempt) of `worker` had a copy of every piece of `output`
 * that it reads, prefetched before the output's node stopped: its read of the output
 * will not find it lost. */
export interface TraceCopy {
  readonly worker: number;
  readonly split: number;
  readonly attempt: number;
  readonly output: TraceOutputRef;
}

/** Partition `partition` of `partitioning` is owned by `worker`. */
export interface TraceOwner {
  readonly partitioning: number;
  readonly partition: number;
  readonly worker: number;
}

/** One step of the history. */
export interface TraceRecord {
  readonly seq: number;
  /** The coordinator's kind of step ("plan", "assign", "process", "worker_gone"...). */
  readonly kind: string;
  /** The step's line in the history, to name it when the model rejects it. */
  readonly text: string;
  /** The node it happened on, or null for the coordinator. */
  readonly node: number | null;
  /** The worker that ran a split ("process"), else null. */
  readonly worker: number | null;
  /** The pipeline it is about (made ready, done, a split of it ran...), or null. */
  readonly pipeline: number | null;
  /** The node that stopped just before this step, or null. */
  readonly stopped: number | null;
  /** If a node stopped: the outputs on it that queued splits of other workers had a
   * copy of, by split; else none. */
  readonly copies: readonly TraceCopy[];
  /** Its messages, one to one with the step's log. */
  readonly messages: readonly TraceStepMessage[];
  /** The splits made at this step (a pipeline became ready). */
  readonly made: readonly TraceSplit[];
  /** The partition owners right after this step, by partitioning and partition. */
  readonly owners: readonly TraceOwner[];
}

export interface Trace {
  readonly plan: TracePlan;
  readonly files: readonly FileToken[];
  readonly records: readonly TraceRecord[];
}

/** The token of the file split `split` reads. */
export const fileToken = (split: number): string => `f${split}`;

const piece = (p: PieceRef): TracePiece => ({ id: p.id, buffer: p.buffer, partition: p.partition, worker: p.worker, split: p.split });

/** A message as a value of the trace: what the model needs of it, nothing more. */
export function traceMessage(m: Message): TraceMessage {
  switch (m.type) {
    case "AddSplits":
      return {
        type: m.type, worker: m.worker, pipeline: m.pipeline,
        splits: m.splits.map((a) => ({
          split: a.split.id, attempt: a.attempt, pieces: a.pieces.map(piece),
          inputs: a.inputs.map((i) => ({ buffer: i.buffer, partition: i.partition, pieces: i.pieces.map(piece) })),
        })),
        filters: m.filters.map((f) => f.filter),
      };
    case "ReleaseBuffer":
      return { type: m.type, worker: m.worker, buffer: m.buffer };
    case "SplitDone":
      return {
        type: m.type, worker: m.worker, pipeline: m.pipeline, split: m.split, attempt: m.attempt,
        pieces: m.pieces.map(piece), partitions: [...new Set(m.pieces.map((p) => p.partition))].sort((a, b) => a - b),
        filters: m.filters.map((f) => f.filter), result: m.result !== null,
      };
    case "SplitFailed":
      return { type: m.type, worker: m.worker, pipeline: m.pipeline, split: m.split, attempt: m.attempt, error: m.error, name: m.name, lost: m.lost ? { worker: m.lost.worker, piece: m.lost.piece } : null };
    case "WorkerGone":
      return { type: m.type, worker: m.worker };
    default: {
      const never: never = m;
      throw internal(`a message of an unknown type: ${JSON.stringify(never)}`);
    }
  }
}

/** The plan's shape in the model's terms. */
function planOf(e: SimExecution): TracePlan {
  const qs = e.coordinator.state;
  const pipelines = e.plan.pipelines.map((p): TracePipeline => {
    const r = p.source.reading();
    const ps = qs.pipelines[p.index];
    if (!ps) throw internal(`the coordinator has no state for P${p.index}`);
    const source: TraceSource = r.kind === "files"
      ? {
          kind: "files", tokens: ps.splits.map((s) => fileToken(s.split.id)), files: r.files.map((f) => f.path),
          skipped: [...ps.skipped], filtered: r.filters.length > 0,
        }
      : { kind: "buffer", buffer: r.buffer.index, whole: r.whole, always: [...r.always] };
    const sink = p.sink.writes();
    return {
      pipeline: p.index, dependsOn: [...p.dependsOn], source,
      wholeInputs: p.chain.flatMap((op) => op.wholeInputs().map((wi) => ({ buffer: wi.buffer.index, per: wi.per }))),
      sink: sink ? sink.index : null,
    };
  });
  const buffers = e.plan.buffers.map((b): TraceBuffer => ({
    buffer: b.index, mode: b.mode, n: b.n, partitioning: b.partitioning, producer: b.producer, consumers: [...b.consumers], enough: b.enough,
  }));
  const workers = e.workers.map((w) => ({ worker: w.id, node: e.nodeOf(w.id) }));
  return { workers, pipelines, buffers, cores: e.cluster.config.cores, queueDepth: e.coordinator.settings.queueDepth };
}

/** The splits made at step `seq`, with what each reads. */
function madeAt(e: SimExecution, seq: number): TraceSplit[] {
  return e.coordinator.state.splits.filter((s) => s.h.since === seq).map((s): TraceSplit => {
    const x = s.split;
    return x.kind === "file"
      ? { kind: "file", split: x.id, pipeline: x.pipeline, token: fileToken(x.id), path: x.file.path }
      : { kind: "buffer", split: x.id, pipeline: x.pipeline, buffer: x.buffer, partition: x.partition, reads: x.outputs.map((o) => ({ split: o.split, partition: o.partition })) };
  });
}

/** The partition owners right after step `seq`. */
function ownersAt(e: SimExecution, seq: number): TraceOwner[] {
  const out: TraceOwner[] = [];
  for (const [partitioning, h] of [...e.coordinator.state.owners].sort((a, b) => a[0] - b[0])) {
    const owners = h.after(seq) ?? {};
    for (const [partition, worker] of Object.entries(owners)) out.push({ partitioning, partition: Number(partition), worker });
  }
  return out.sort((a, b) => a.partitioning - b.partitioning || a.partition - b.partition);
}

/** The outputs on the node of `stop` that queued splits of other workers had a copy
 * of: every piece of the output the split reads, prefetched before the stop. A copy
 * the worker dropped later (to make room) counts only if its split did not fail for
 * a lost piece: dropped after the split read it, it was used. The split's run is
 * atomic, so a copy dropped before it ran made it fail. `failedLost` holds the
 * attempts that failed for a lost piece, as `worker:split:attempt`. */
export function copiesAt(stop: NodeStop, failedLost: ReadonlySet<string>): TraceCopy[] {
  const byOutput = new Map<string, { copy: TraceCopy; all: boolean }>();
  for (const c of stop.copies) {
    const has = c.copy !== null && !(c.copy.dropped && failedLost.has(`${c.worker}:${c.split}:${c.attempt}`));
    const key = `${c.worker}:${c.split}:${c.attempt}:${c.ref.split}:${c.ref.partition}`;
    const seen = byOutput.get(key);
    if (seen) seen.all &&= has;
    else byOutput.set(key, { copy: { worker: c.worker, split: c.split, attempt: c.attempt, output: { split: c.ref.split, partition: c.ref.partition } }, all: has });
  }
  return [...byOutput.values()].filter((x) => x.all).map((x) => x.copy)
    .sort((a, b) => a.worker - b.worker || a.split - b.split || a.attempt - b.attempt || a.output.split - b.output.split || a.output.partition - b.output.partition);
}

/** The trace of a kostka run: its plan in the model's terms, its file tokens, and one
 * record per step of its history, in order. */
export function exportTrace(e: SimExecution): Trace {
  const plan = planOf(e);
  const files = plan.pipelines.flatMap((p) => {
    if (p.source.kind !== "files") return [];
    const ps = e.coordinator.state.pipelines[p.pipeline]!; // planOf checked it is there
    return ps.splits.map((s): FileToken => {
      const x = s.split;
      if (x.kind !== "file") throw internal(`split ${x.id} of scan P${p.pipeline} reads no file`);
      return { token: fileToken(x.id), pipeline: p.pipeline, split: x.id, path: x.file.path };
    });
  });
  const stopped = new Map<number, NodeStop>();
  for (const s of e.stops) {
    const other = stopped.get(s.before);
    if (other !== undefined) throw internal(`nodes ${other.node} and ${s.node} both stopped before step ${s.before}: a stop makes a step`);
    stopped.set(s.before, s);
  }
  // the attempts that failed for a lost piece, by worker, split and attempt
  const failedLost = new Set<string>();
  e.events.forEach((_, seq) => {
    for (const { message: m } of e.messagesAt(seq)) if (m.type === "SplitFailed" && m.lost) failedLost.add(`${m.worker}:${m.split}:${m.attempt}`);
  });
  const records = e.events.map((step, seq): TraceRecord => {
    if (step.seq !== seq) throw internal(`step ${seq} of the history says it is step ${step.seq}`);
    const sent = e.messagesAt(seq);
    const messages = sent.map((m: SentMessage) => ({ dir: m.dir, message: traceMessage(m.message) }));
    if (messages.length !== step.messages.length) throw internal(`step ${seq} logs ${step.messages.length} messages, but has ${messages.length} values`);
    messages.forEach((m, i) => {
      const logged = step.messages[i]!; // the lengths are the same
      if (logged.type !== m.message.type || logged.dir !== m.dir) throw internal(`message ${i} of step ${seq} is logged as ${logged.dir} ${logged.type}, but its value is ${m.dir} ${m.message.type}`);
    });
    const ran = step.kind === "process" ? messages.find((m) => m.message.type === "SplitDone" || m.message.type === "SplitFailed") : undefined;
    const stop = stopped.get(seq);
    return {
      seq, kind: step.kind, text: step.text, node: step.node, worker: ran ? ran.message.worker : null, pipeline: step.refs.pipeline ?? null,
      stopped: stop ? stop.node : null, copies: stop ? copiesAt(stop, failedLost) : [], messages,
      made: madeAt(e, seq), owners: ownersAt(e, seq),
    };
  });
  return { plan, files, records };
}
