------------------------------ MODULE KostkaProtocol ------------------------------
(***************************************************************************)
(* A model of the protocol between kostka's coordinator and its workers   *)
(* (src/engines/kostka/coordinator/coordinator.ts, worker/worker.ts and    *)
(* sim.ts), at the level of splits, outputs, buffers, partition owners and *)
(* attempts, with no rows. TLC explores every order of its steps on a      *)
(* small instance (the MC*.tla and MC*.cfg files next to it) and checks    *)
(* the properties at the end of this file in every state it reaches.      *)
(*                                                                         *)
(* Rows are replaced by tokens: a file split reads one token (its file),   *)
(* and a split's outputs carry the tokens it read. That is enough to state *)
(* that the dataflow loses and duplicates nothing.                         *)
(*                                                                         *)
(* The names follow the code (coordinator/state.ts): a split is pending,   *)
(* queued, done, skipped or failed; an output is available, lost or        *)
(* released; a buffer is empty, filling, sealed or released.               *)
(*                                                                         *)
(* Where the code follows a policy (which worker gets a split, how a       *)
(* buffer's outputs are cut into splits, who owns a partition), the model  *)
(* lets the coordinator make any choice the rules allow, so it checks      *)
(* every policy, the code's among them.                                    *)
(*                                                                         *)
(* It models pipelines that read files or a buffer's outputs as a stream, *)
(* read buffers whole (build sides), and write to a buffer or the result;  *)
(* partition owners, an idle worker taking over a partition, recovery from *)
(* lineage through several pipelines, back to the scans; a Limit's gather  *)
(* that skips its producer's pending splits never sent once it holds      *)
(* Enough tokens; and runtime filters, by their effect only: a scan with  *)
(* one may get fewer file splits than it has files.                        *)
(*                                                                         *)
(* Each node runs one worker, so a worker and its node are one: stopping   *)
(* node w stops worker w. A worker has Cores cores and runs up to Cores    *)
(* of its splits at once; starting a split and finishing it are steps of  *)
(* their own, so the splits of one worker interleave. The coordinator      *)
(* gives a worker at most QueueDepth splits not done, across pipelines.   *)
(* A worker prefetches what its splits read before they run. The model    *)
(* has no rows, so prefetch shows only where it changes what a read sees: *)
(* a piece a split prefetched before the piece's node stopped can still   *)
(* be read.                                                                *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
    \* The workers, one per node: worker w is on node w, and stopping the
    \* node stops the worker.
    Workers,
    \* The plan's pipelines: a function from pipeline number to a record
    \*   dependsOn:   the pipelines that must be done before it is ready
    \*   source:      what it reads: [files |-> a sequence of file tokens,
    \*                buffer |-> NoBuffer] for a scan, or [files |-> <<>>,
    \*                buffer |-> b] for a buffer, with whole (one split per
    \*                partition) and always (partitions that get a split even
    \*                when empty)
    \*   wholeInputs: buffers it reads whole (build sides), as a set of
    \*                [buffer |-> b, per |-> "partition" or "all"]
    \*   sink:        the buffer it writes, or NoBuffer for the result
    \*   filtered:    whether a runtime filter can rule out some of its files
    Pipes,
    \* The plan's buffers: a function from buffer number to a record with
    \* mode ("shuffle", "broadcast", "gather"), n (its partitions),
    \* partitioning, producer, consumers (a set of pipelines) and enough
    \* (NoLimit, or the tokens a Limit needs).
    Bufs,
    \* The partition a token goes to in a shuffle (the code's hash is a fixed
    \* function too).
    Part,
    \* The splits a worker runs at once at most: one per core.
    Cores,
    \* The splits queued or running on a worker at most, across pipelines:
    \* the coordinator's limit. The simulation sets it to 2 * Cores (one
    \* running and one next per core).
    QueueDepth,
    \* How many nodes may stop.
    MaxStops,
    \* Whether a split may fail with an error (out of memory), which fails
    \* the query. An error may come at any step, so it multiplies the states:
    \* a configuration checks either errors or stops.
    Errors

NoBuffer == -1
NoWorker == -1
NoLimit == -1

Pipelines == DOMAIN Pipes
Buffers == DOMAIN Bufs
Range(s) == {s[i] : i \in DOMAIN s}

ReadsFiles(p) == Pipes[p].source.buffer = NoBuffer
SourceBuffer(p) == Pipes[p].source.buffer
Partitionings == {Bufs[b].partitioning : b \in Buffers}
PartitionsOf(x) == 0..(Bufs[CHOOSE b \in Buffers : Bufs[b].partitioning = x].n - 1)
\* The pipeline whose sink is the result.
Root == CHOOSE p \in Pipelines : Pipes[p].sink = NoBuffer
FileTokens == UNION {Range(Pipes[p].source.files) : p \in Pipelines}

ASSUME Cores \in Nat \ {0} /\ QueueDepth \in Nat /\ QueueDepth >= Cores
ASSUME MaxStops \in Nat /\ Errors \in BOOLEAN
ASSUME \E p \in Pipelines : Pipes[p].sink = NoBuffer
ASSUME \A b \in Buffers : \A c \in Buffers :
         Bufs[b].partitioning = Bufs[c].partitioning => Bufs[b].n = Bufs[c].n
\* A buffer read whole is read by the pipeline it is read whole in.
ASSUME \A p \in Pipelines : \A wi \in Pipes[p].wholeInputs : p \in Bufs[wi.buffer].consumers
\* A Limit's Enough is on a gather (the code puts it on the gather a Limit
\* reads), and a plan has one Limit at most, so that EnoughRows can name it.
ASSUME \A b \in Buffers : Bufs[b].enough # NoLimit =>
         Bufs[b].mode = "gather" /\ Bufs[b].enough \in Nat \ {0}
ASSUME Cardinality({b \in Buffers : Bufs[b].enough # NoLimit}) <= 1
\* The model's instances put a Limit over a scan, so that TokensInto can
\* leave out the files of skipped splits simply. (The code also allows a
\* Limit over a join; such an instance would need TokensInto to follow
\* skipped buffer splits too.)
ASSUME \A b \in Buffers : Bufs[b].enough # NoLimit => ReadsFiles(Bufs[b].producer)
\* A runtime filter rules out files: only a scan has one.
ASSUME \A p \in Pipelines : Pipes[p].filtered => ReadsFiles(p)

VARIABLES
    workerUp,    \* the infrastructure: whether each worker's node is up
    cluster,     \* the coordinator's view of each worker: "up" or "gone"
    stops,       \* how many nodes stopped
    pipeStatus,  \* each pipeline: "waiting", "running" or "done"
    splits,      \* a sequence (by split id) of records: what a split reads
                 \* (file, or reads: a set of output keys), its pipeline and
                 \* partition, and status, worker, attempt
    outputs,     \* <<split, partition>> -> [buffer, status, worker, attempt, tokens]
    bufStatus,   \* each buffer: "empty", "filling", "sealed" or "released"
    owners,      \* partitioning -> partition -> its owner worker (or NoWorker)
    queue,       \* worker -> the splits it was sent and has not finished, in
                 \* the order they came, each waiting or running
    store,       \* worker -> the pieces it holds: [buffer, key, attempt, tokens]
    cache,       \* worker -> the build sides it read whole and keeps as hash
                 \* tables: [pipeline, buffer, part] (WorkerNode's cache)
    inbox,       \* the events sent to the coordinator and not handled yet
    result,      \* the result pipeline's reports the coordinator took: a set of
                 \* [split, attempt, tokens] (a set, not a sequence: the order
                 \* they came in does not matter, and keeping it would only
                 \* multiply the states)
    query,       \* "running", "done" or "failed"
    failure      \* why it failed: "none", "error" (a split's), "missing" (a
                 \* piece a split read was not there), or "no worker"

vars == <<workerUp, cluster, stops, pipeStatus, splits, outputs, bufStatus,
          owners, queue, store, cache, inbox, result, query, failure>>

-----------------------------------------------------------------------------
(* Shapes, for TypeOK. *)

SplitStatuses == {"pending", "queued", "done", "skipped", "failed"}
OutputKeys == Nat \X Nat
SplitRecords == [pipeline : Pipelines, file : FileTokens \cup {""},
                 partition : Nat, reads : SUBSET OutputKeys,
                 status : SplitStatuses, worker : Workers \cup {NoWorker},
                 attempt : Nat]
OutputRecords == [buffer : Buffers, status : {"available", "lost", "released"},
                  worker : Workers, attempt : Nat \ {0}, tokens : SUBSET FileTokens]
Refs == [key : OutputKeys, holder : Workers, attempt : Nat]
Pieces == [buffer : Buffers, key : OutputKeys, attempt : Nat \ {0}, tokens : SUBSET FileTokens]
\* A split a worker was sent (AddSplits): refs are the outputs it reads as a
\* stream, whole the outputs of the buffers it reads whole, each with where
\* it was when the split was sent; running, whether a core runs it; and
\* fetched, copies of the pieces it prefetched from a node that stopped
\* since (the copies it took from a node still up need no record: a read
\* there finds the same piece).
Entries == [split : Nat \ {0}, attempt : Nat \ {0}, pipeline : Pipelines,
            refs : SUBSET Refs, whole : SUBSET Refs, running : BOOLEAN,
            fetched : SUBSET Pieces]
EventTypes == {"SplitDone", "SplitFailed", "WorkerGone"}
\* Every event has every field, so that TLC can compare any two.
Events == [type : EventTypes, worker : Workers, split : Nat, attempt : Nat,
           outs : SUBSET [part : Nat, tokens : SUBSET FileTokens],
           result : SUBSET FileTokens, error : {"none", "lost", "error", "missing"}]

SplitDone(w, s, a, outs, res) ==
    [type |-> "SplitDone", worker |-> w, split |-> s, attempt |-> a,
     outs |-> outs, result |-> res, error |-> "none"]
SplitFailed(w, s, a, error) ==
    [type |-> "SplitFailed", worker |-> w, split |-> s, attempt |-> a,
     outs |-> {}, result |-> {}, error |-> error]
WorkerGone(w) ==
    [type |-> "WorkerGone", worker |-> w, split |-> 0, attempt |-> 0,
     outs |-> {}, result |-> {}, error |-> "none"]

-----------------------------------------------------------------------------
(* Helpers. *)

UpWorkers == {w \in Workers : cluster[w] = "up"}
SplitIds == DOMAIN splits

\* Urgent events are handled before anything else happens:
\* - a WorkerGone, because sim.ts hands it to the coordinator at once, when
\*   the node stops;
\* - a SplitFailed with an error, which fails the query. Letting other steps
\*   happen before it arrives would add nothing to check: until then the
\*   state is the one where the split's SplitDone is on its way, which the
\*   model has anyway (and a node stop loses either the same way). Letting
\*   them happen would only multiply the states.
Urgent(e) == e.type = "WorkerGone" \/ (e.type = "SplitFailed" /\ e.error = "error")
UrgentPending == \E e \in inbox : Urgent(e)
\* Workers and the coordinator act only while the query runs and nothing is
\* urgent.
Acting == query = "running" /\ ~UrgentPending

\* Pipeline p can be made ready: it waits, and what it depends on is done.
CanReady(p) == pipeStatus[p] = "waiting" /\ \A d \in Pipes[p].dependsOn : pipeStatus[d] = "done"
\* The coordinator makes a pipeline ready in the same step as the event that
\* finished what it depends on (Coordinator.complete calls schedule), so no
\* other step comes between them: the model makes it ready before anything
\* else happens, as it does with an urgent event. Letting other steps come
\* between would only add states the code never reaches.
ReadyPending == \E p \in Pipelines : CanReady(p)
\* Steps other than Ready and Receive happen only when the coordinator has
\* nothing urgent and no pipeline to make ready. (A stopped node has one
\* worker, so its one WorkerGone is handled before the coordinator decides
\* anything else.)
Idle == Acting /\ ~ReadyPending

\* The splits queued on w, of every pipeline, as the coordinator counts them:
\* a split whose SplitDone is on its way still counts.
QueuedOn(w) == {i \in SplitIds : splits[i].status = "queued" /\ splits[i].worker = w}

\* The splits of p queued on w.
QueuedOf(p, w) == {i \in QueuedOn(w) : splits[i].pipeline = p}

\* The places in w's queue of the splits a core runs.
RunningOn(w) == {j \in DOMAIN queue[w] : queue[w][j].running}

\* The partition token t goes to in buffer b.
PartOf(b, t) == IF Bufs[b].mode = "shuffle" THEN Part[t] ELSE 0

\* The outputs of buffer b in partition part, as the coordinator knows them.
OutputsOf(b, part) == {k \in DOMAIN outputs : outputs[k].buffer = b /\ k[2] = part}

\* The partition of whole input wi that split s reads: all of it (partition 0
\* of a broadcast), or the split's own partition (Coordinator.inputsOf). A
\* file split's partition is 0.
WholePart(s, wi) == IF wi.per = "all" THEN 0 ELSE s.partition

\* The outputs split s reads whole.
WholeKeys(s) == UNION {OutputsOf(wi.buffer, WholePart(s, wi)) : wi \in Pipes[s.pipeline].wholeInputs}

\* A pending split is blocked (Coordinator.blocked) when an output it reads
\* is not available, or a buffer it reads whole is being made (its producer
\* is not done) or has an output of its partition that is not available.
\* The output check on a buffer read whole is a second guard: the producer
\* check implies it, because Recover runs a lost or released output's
\* producer again in the step that finds it, so its producer is not done
\* while it is not available (WholeReadsWait checks this).
Blocked(i) ==
    LET s == splits[i]
    IN \/ \E k \in s.reads : outputs[k].status # "available"
       \/ \E wi \in Pipes[s.pipeline].wholeInputs :
            \/ pipeStatus[Bufs[wi.buffer].producer] # "done"
            \/ \E k \in OutputsOf(wi.buffer, WholePart(s, wi)) : outputs[k].status # "available"

\* Worker w may get split i now (Coordinator.eligible): it is pending, not
\* blocked, and reads files or a partition w owns.
MayGet(i, w) ==
    LET p == splits[i].pipeline
    IN /\ splits[i].status = "pending"
       \* an IF, not a disjunction: TLC takes each disjunct of a step as a
       \* step of its own, and a file split has no partition owner
       /\ IF ReadsFiles(p) THEN TRUE
          ELSE owners[Bufs[SourceBuffer(p)].partitioning][splits[i].partition] = w
       /\ ~Blocked(i)

\* The splits of p worker w may get now.
Eligible(p, w) == {i \in SplitIds : splits[i].pipeline = p /\ MayGet(i, w)}

\* Every way to cut the set S into non-empty groups.
Cuts(S) == {P \in SUBSET ((SUBSET S) \ {{}}) :
              /\ UNION P = S
              /\ \A x, y \in P : x # y => x \cap y = {}}

\* A sequence of the elements of a finite set, in a fixed order.
SetToSeq(S) == CHOOSE f \in [1..Cardinality(S) -> S] : \A i, j \in DOMAIN f : i # j => f[i] # f[j]

NewSplit(p, file, part, reads) ==
    [pipeline |-> p, file |-> file, partition |-> part, reads |-> reads,
     status |-> "pending", worker |-> NoWorker, attempt |-> 0]

\* The groups of outputs a buffer reader's splits read, partition by
\* partition: one group per partition when it reads them whole, else any cut.
\* A partition with no outputs gets one empty group if it is in `always`.
GroupsOf(p, part) ==
    LET b == SourceBuffer(p)
        outs == OutputsOf(b, part)
    IN IF outs = {}
       THEN IF part \in Pipes[p].source.always THEN {{{}}} ELSE {{}}
       ELSE IF Pipes[p].source.whole THEN {{outs}} ELSE Cuts(outs)

\* Every sequence of the splits of partitions part..last of p's input buffer:
\* for each partition, a split per group of one of its possible groupings.
RECURSIVE BufferSplits(_, _, _)
BufferSplits(p, part, last) ==
    IF part > last THEN {<<>>}
    ELSE {LET groups == SetToSeq(g)
          IN [i \in 1..Len(groups) |-> NewSplit(p, "", part, groups[i])] \o rest :
            g \in GroupsOf(p, part), rest \in BufferSplits(p, part + 1, last)}

\* The numbers of set S of numbers, in increasing order.
Sorted(S) == CHOOSE f \in [1..Cardinality(S) -> S] : \A i, j \in DOMAIN f : i < j => f[i] < f[j]

\* The files of scan p that may be made into splits: all of them, or, when p
\* has a runtime filter, any of them (the filter's keys rule out the files
\* whose min and max cannot hold one; the model leaves the keys out, so any
\* file may be ruled out, all of them too), in the order of the plan.
KeptFiles(p) ==
    LET files == Pipes[p].source.files
    IN IF Pipes[p].filtered
       THEN {[i \in 1..Cardinality(S) |-> files[Sorted(S)[i]]] : S \in SUBSET DOMAIN files}
       ELSE {files}

\* The possible splits of a pipeline when it becomes ready
\* (Coordinator.makeSplits): one per file a runtime filter does not rule
\* out, or cut from its input's outputs.
SplitChoices(p) ==
    IF ReadsFiles(p)
    THEN {[i \in DOMAIN kept |-> NewSplit(p, kept[i], 0, {})] : kept \in KeptFiles(p)}
    ELSE BufferSplits(p, 0, Bufs[SourceBuffer(p)].n - 1)

\* The ways to give each partition in todo (pairs <<partitioning,
\* partition>>) an owner among the workers in up: any of them. Trace
\* validation replaces it (KostkaTrace.tla, TraceOwnerChoices) with the one
\* the code chose: with 8 partitions and 4 workers there are 65,536 ways,
\* too many to try at each step of a trace.
OwnerChoices(todo, up) == [todo -> up]

\* The place of token t in sequence s of distinct tokens.
IndexOf(s, t) == CHOOSE i \in DOMAIN s : s[i] = t

\* new \in SplitChoices(p), said without listing SplitChoices(p): trace
\* validation (KostkaTrace.tla) checks the splits the code made, and with 16
\* files or outputs, SplitChoices has too many members to list. File splits:
\* the scan's files in the plan's order, maybe fewer with a runtime filter.
\* Buffer splits: by partition, in order, each partition's groups as
\* GroupsOf allows (a set of groups is checked as a member of Cuts without
\* listing Cuts).
IsSplitChoice(p, new) ==
    IF ReadsFiles(p)
    THEN LET files == Pipes[p].source.files
             kept == [i \in DOMAIN new |-> new[i].file]
         IN /\ \A i \in DOMAIN new : new[i] = NewSplit(p, kept[i], 0, {})
            /\ IF Pipes[p].filtered
               THEN /\ Range(kept) \subseteq Range(files)
                    /\ \A i, j \in DOMAIN kept : i < j => IndexOf(files, kept[i]) < IndexOf(files, kept[j])
               ELSE kept = files
    ELSE LET n == Bufs[SourceBuffer(p)].n
         IN /\ \A i \in DOMAIN new : new[i].partition \in 0..(n - 1)
                                     /\ new[i] = NewSplit(p, "", new[i].partition, new[i].reads)
            /\ \A i, j \in DOMAIN new : i < j => new[i].partition <= new[j].partition
            /\ \A part \in 0..(n - 1) :
                 LET ids == {i \in DOMAIN new : new[i].partition = part}
                     groups == {new[i].reads : i \in ids}
                 IN /\ Cardinality(groups) = Cardinality(ids)
                    /\ groups \in GroupsOf(p, part)

\* Who still needs output k (Coordinator.needed), given the splits sp: a
\* reader that has not started, or a pending or queued split that reads it,
\* as a stream or whole (any split for a buffer read all whole, a split of
\* its partition for one read per partition).
Needed(k, sp) ==
    LET b == outputs[k].buffer
    IN \E c \in Bufs[b].consumers :
         \/ pipeStatus[c] = "waiting"
         \/ \E i \in DOMAIN sp :
              /\ sp[i].pipeline = c
              /\ sp[i].status \in {"pending", "queued"}
              /\ \/ k \in sp[i].reads
                 \/ \E wi \in Pipes[c].wholeInputs : wi.buffer = b /\ WholePart(sp[i], wi) = k[2]

\* The buffers every reader is done with (Coordinator.release).
ToRelease(ps, bs) ==
    {b \in Buffers : /\ bs[b] = "sealed"
                     /\ Bufs[b].consumers # {}
                     /\ \A c \in Bufs[b].consumers : ps[c] = "done"}

\* Pipeline p is done (Coordinator.complete), starting from the pipeline and
\* buffer statuses and outputs ps, bs and outs: its buffer is sealed, buffers
\* nobody reads any more are released (and their pieces freed on every worker
\* up), and the query is done when every pipeline is.
Complete(p, ps, bs, outs) ==
    LET ps2 == [ps EXCEPT ![p] = "done"]
        sink == Pipes[p].sink
        bs1 == IF sink = NoBuffer THEN bs ELSE [bs EXCEPT ![sink] = "sealed"]
        rel == ToRelease(ps2, bs1)
    IN /\ pipeStatus' = ps2
       /\ bufStatus' = [b \in Buffers |-> IF b \in rel THEN "released" ELSE bs1[b]]
       /\ outputs' = [k \in DOMAIN outs |->
                        IF outs[k].buffer \in rel /\ outs[k].status = "available"
                        THEN [outs[k] EXCEPT !.status = "released"]
                        ELSE outs[k]]
       /\ store' = [w \in Workers |->
                      IF cluster[w] = "up" THEN {x \in store[w] : x.buffer \notin rel}
                      ELSE store[w]]
       \* ReleaseBuffer drops the hash tables built from the buffer too
       /\ cache' = [w \in Workers |->
                      IF cluster[w] = "up" THEN {c \in cache[w] : c.buffer \notin rel}
                      ELSE cache[w]]
       /\ query' = IF \A q \in Pipelines : ps2[q] = "done" THEN "done" ELSE query

\* The query fails (Coordinator.splitFailed, workerGone).
Fail(why) == /\ query' = "failed"
             /\ failure' = why

-----------------------------------------------------------------------------
(* The steps. *)

Init ==
    /\ workerUp = [w \in Workers |-> TRUE]
    /\ cluster = [w \in Workers |-> "up"]
    /\ stops = 0
    /\ pipeStatus = [p \in Pipelines |-> "waiting"]
    /\ splits = <<>>
    /\ outputs = [k \in {} |-> 0]
    /\ bufStatus = [b \in Buffers |-> "empty"]
    /\ owners = [x \in Partitionings |-> [i \in PartitionsOf(x) |-> NoWorker]]
    /\ queue = [w \in Workers |-> <<>>]
    /\ store = [w \in Workers |-> {}]
    /\ cache = [w \in Workers |-> {}]
    /\ inbox = {}
    /\ result = {}
    /\ query = "running"
    /\ failure = "none"

\* ReadyWith(p, new): pipeline p is made ready with the splits new (one of
\* SplitChoices(p)), and partitions of its input with no live owner get one
\* (any worker up). With no splits, it is done at once. Its callers check
\* first that p can be made ready (Acting /\ CanReady(p)).
ReadyWith(p, new) ==
    /\ splits' = splits \o new
    /\ IF ReadsFiles(p) THEN UNCHANGED owners
       ELSE LET x == Bufs[SourceBuffer(p)].partitioning
                parts == {new[i].partition : i \in DOMAIN new}
                todo == {y \in parts : owners[x][y] = NoWorker \/ cluster[owners[x][y]] # "up"}
            IN \E f \in OwnerChoices({<<x, y>> : y \in todo}, UpWorkers) :
                 owners' = [owners EXCEPT ![x] = [y \in DOMAIN owners[x] |-> IF y \in todo THEN f[<<x, y>>] ELSE owners[x][y]]]
    /\ IF new = <<>>
       THEN Complete(p, pipeStatus, bufStatus, outputs)
       ELSE /\ pipeStatus' = [pipeStatus EXCEPT ![p] = "running"]
            /\ UNCHANGED <<bufStatus, outputs, store, cache, query>>
    /\ UNCHANGED <<workerUp, cluster, stops, queue, inbox, result, failure>>

\* Ready(p): p is made ready with any splits the rules allow. The check
\* that p can be made ready comes first: SplitChoices tries every way to
\* group outputs into splits, too slow to compute in every state.
Ready(p) ==
    /\ Acting
    /\ CanReady(p)
    /\ \E new \in SplitChoices(p) : ReadyWith(p, new)

\* Where output k is now: the worker holding it and the attempt that made it
\* (Coordinator.piecesOf, inputsOf).
Ref(k) == [key |-> k, holder |-> outputs[k].worker, attempt |-> outputs[k].attempt]

\* Split i goes to worker w with attempt + 1: AddSplits reaches w at once,
\* with where the outputs it reads, as a stream and whole, are now. It
\* waits at the end of w's queue until a core is free.
SendSplit(i, w) ==
    LET s == splits[i]
    IN /\ splits' = [splits EXCEPT ![i].status = "queued", ![i].worker = w,
                                   ![i].attempt = @ + 1]
       /\ queue' = [queue EXCEPT ![w] = Append(@,
                      [split |-> i, attempt |-> s.attempt + 1, pipeline |-> s.pipeline,
                       refs |-> {Ref(k) : k \in s.reads},
                       whole |-> {Ref(k) : k \in WholeKeys(s)},
                       running |-> FALSE, fetched |-> {}])]

\* Dispatch(i, w): split i is pending and not blocked; w is up, owns its
\* partition (or i reads a file), and has room: fewer than QueueDepth splits
\* queued, of every pipeline.
Dispatch(i, w) ==
    LET p == splits[i].pipeline
    IN /\ Idle
       /\ cluster[w] = "up"
       /\ pipeStatus[p] = "running"
       /\ MayGet(i, w)
       /\ Cardinality(QueuedOn(w)) < QueueDepth
       /\ SendSplit(i, w)
       /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, outputs, bufStatus,
                      owners, store, cache, inbox, result, query, failure>>

\* Move(p, y, w): worker w is up, has room, and has nothing of p to do (none
\* queued, none it may get), and partition y of p's input has splits, none
\* of which went out yet: y moves to w from its owner (Coordinator.move),
\* and one of its splits goes to w at once, as Coordinator.fill does right
\* after the move (so that the partition cannot move back before it
\* starts). Which partition moves is free: the code takes the last of the
\* owner with most.
Move(p, y, w) ==
    LET x == Bufs[SourceBuffer(p)].partitioning
        mine == {i \in SplitIds : splits[i].pipeline = p /\ splits[i].partition = y}
    IN /\ Idle
       /\ ~ReadsFiles(p)
       /\ pipeStatus[p] = "running"
       /\ cluster[w] = "up"
       /\ owners[x][y] # w
       /\ mine # {}
       /\ \A i \in mine : /\ splits[i].status = "pending"
                          /\ splits[i].attempt = 0
                          /\ ~Blocked(i)
       /\ Cardinality(QueuedOn(w)) < QueueDepth
       /\ QueuedOf(p, w) = {}
       /\ Eligible(p, w) = {}
       /\ owners' = [owners EXCEPT ![x][y] = w]
       /\ \E i \in mine : SendSplit(i, w)
       /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, outputs, bufStatus,
                      store, cache, inbox, result, query, failure>>

\* The outputs attempt a of split i writes to buffer b (none for the
\* result), by partition: each token it read as a stream goes to the
\* partition Part gives it. Trace validation replaces this definition
\* (KostkaTrace.tla, TraceOuts): in the code, a file's rows go to several
\* partitions, and which ones depends on the rows, which the model leaves out.
Outs(b, i, a, tokens) ==
    IF b = NoBuffer THEN {}
    ELSE {[part |-> x, tokens |-> {t \in tokens : PartOf(b, t) = x}] :
            x \in {PartOf(b, t) : t \in tokens}}

\* The pieces the split of queue entry e on worker w reads: those it reads
\* as a stream, and those of a build side it has no hash table of yet (a
\* table built by an earlier split of the partition is kept, and its pieces
\* are not read again, even if their worker is gone since).
Reads(w, e) ==
    e.refs \cup {r \in e.whole : [pipeline |-> e.pipeline, buffer |-> outputs[r.key].buffer,
                                  part |-> r.key[2]] \notin cache[w]}

\* What a read of the piece at r finds for queue entry e: the piece on its
\* worker, if that worker is up; else the copy e prefetched before the
\* worker's node stopped, if it did.
Have(e, r) ==
    IF workerUp[r.holder]
    THEN {x \in store[r.holder] : x.key = r.key /\ x.attempt = r.attempt}
    ELSE {x \in e.fetched : x.key = r.key /\ x.attempt = r.attempt}

\* Sequence s without its j-th element.
RemoveAt(s, j) == [i \in 1..(Len(s) - 1) |-> IF i < j THEN s[i] ELSE s[i + 1]]

\* Start(w): a core of worker w is free (fewer than Cores of its splits
\* run), and the oldest split in its queue that is not running starts.
Start(w) ==
    /\ Idle
    /\ workerUp[w]
    /\ Cardinality(RunningOn(w)) < Cores
    /\ \E j \in DOMAIN queue[w] : ~queue[w][j].running
    /\ LET j == CHOOSE j \in DOMAIN queue[w] :
                  ~queue[w][j].running /\ \A i \in 1..(j - 1) : queue[w][i].running
       IN queue' = [queue EXCEPT ![w][j].running = TRUE]
    /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, splits, outputs,
                   bufStatus, owners, store, cache, inbox, result, query, failure>>

\* Finish(w, j): the running split at place j of w's queue ends. If a piece
\* it reads, as a stream or whole, is on a worker that is gone and was not
\* prefetched before, it sends SplitFailed (lost); it may keep the hash
\* tables of the build sides it could read. Otherwise it sends SplitDone
\* with its outputs' tokens, by partition, and keeps them as pieces, and the
\* build sides it read whole as hash tables. Only the tokens it reads as a
\* stream go on: a build side read whole is not passed on
\* (WholeInputsComplete checks that the split was given all of it).
Finish(w, j) ==
    /\ Idle
    /\ workerUp[w]
    /\ j \in RunningOn(w)
    /\ LET e == queue[w][j]
           p == e.pipeline
           s == splits[e.split]
           tokens == IF ReadsFiles(p) THEN {s.file}
                     ELSE UNION {x.tokens : x \in UNION {Have(e, r) : r \in e.refs}}
           b == Pipes[p].sink
           outs == Outs(b, e.split, e.attempt, tokens)
           \* the build sides it reads whole, as the worker's cache keys them
           tables == {[pipeline |-> p, buffer |-> wi.buffer, part |-> WholePart(s, wi)] :
                        wi \in Pipes[p].wholeInputs}
           reads == Reads(w, e)
           \* the build sides it could read all of: then it may have built their
           \* hash tables before a piece it reads as a stream turned out lost
           \* (the code fetches stream pieces one at a time, and a split that
           \* fails keeps the tables it built)
           built == IF \A r \in reads \ e.refs : Have(e, r) # {} THEN tables ELSE {}
       IN /\ queue' = [queue EXCEPT ![w] = RemoveAt(@, j)]
          /\ CASE \E r \in reads : ~workerUp[r.holder] /\ Have(e, r) = {} ->
                    /\ inbox' = inbox \cup {SplitFailed(w, e.split, e.attempt, "lost")}
                    /\ UNCHANGED store
                    /\ \E kept \in {{}, built} : cache' = [cache EXCEPT ![w] = @ \cup kept]
               [] \E r \in reads : Have(e, r) = {} ->
                    \* a piece was freed while a split still reads it
                    /\ inbox' = inbox \cup {SplitFailed(w, e.split, e.attempt, "missing")}
                    /\ UNCHANGED <<store, cache>>
               [] OTHER ->
                    /\ inbox' = inbox \cup {SplitDone(w, e.split, e.attempt, outs,
                                              IF b = NoBuffer THEN tokens ELSE {})}
                    /\ store' = [store EXCEPT ![w] = @ \cup
                                   {[buffer |-> b, key |-> <<e.split, o.part>>,
                                     attempt |-> e.attempt, tokens |-> o.tokens] : o \in outs}]
                    /\ cache' = [cache EXCEPT ![w] = @ \cup tables]
    /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, splits, outputs,
                   bufStatus, owners, result, query, failure>>

\* RunFails(w, j): the running split at place j of w's queue fails with an
\* error (it stands for running out of memory). Not fair: it may never
\* happen.
RunFails(w, j) ==
    /\ Errors
    /\ Idle
    /\ workerUp[w]
    /\ j \in RunningOn(w)
    /\ LET e == queue[w][j]
       IN /\ queue' = [queue EXCEPT ![w] = RemoveAt(@, j)]
          /\ inbox' = inbox \cup {SplitFailed(w, e.split, e.attempt, "error")}
    /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, splits, outputs,
                   bufStatus, owners, store, cache, result, query, failure>>

\* What the splits of other workers may have prefetched from node n before
\* it stops: <<v, j, x>> for piece x on n that the split at place j of
\* worker v's queue reads (running or not: a running split may have read
\* it already).
Prefetchable(n) ==
    LET on(v, j) == {y \in store[n] : \E r \in Reads(v, queue[v][j]) :
                       r.holder = n /\ y.key = r.key /\ y.attempt = r.attempt}
    IN UNION {UNION {{<<v, j, x>> : x \in on(v, j)} : j \in DOMAIN queue[v]} :
                v \in Workers \ {n}}

\* The ways the splits of other workers may have prefetched from node n
\* before it stops: any of what they could have. Trace validation replaces
\* it (KostkaTrace.tla, TracePrefetchChoices) with the one way the code's
\* prefetch took.
PrefetchChoices(n) == SUBSET Prefetchable(n)

\* StopNode(n): node n stops, at most MaxStops times, while the query runs.
\* Its worker loses its queue, pieces and hash tables, the events it sent
\* that are still in the inbox are lost, and a WorkerGone is sent. Any of
\* the pieces on n that splits of other workers read may have been
\* prefetched by them before the stop (TLC tries every choice,
\* PrefetchChoices): those splits keep a copy and read it when they finish.
StopNode(n) ==
    /\ Idle
    /\ stops < MaxStops
    /\ workerUp[n]
    /\ stops' = stops + 1
    /\ workerUp' = [workerUp EXCEPT ![n] = FALSE]
    /\ \E got \in PrefetchChoices(n) :
         LET copies(v, j) == {t[3] : t \in {u \in got : u[1] = v /\ u[2] = j}}
         IN queue' = [v \in Workers |->
                        IF v = n THEN <<>>
                        ELSE [j \in DOMAIN queue[v] |->
                                [queue[v][j] EXCEPT !.fetched = @ \cup copies(v, j)]]]
    /\ store' = [store EXCEPT ![n] = {}]
    /\ cache' = [cache EXCEPT ![n] = {}]
    /\ inbox' = {e \in inbox : e.worker # n} \cup {WorkerGone(n)}
    /\ UNCHANGED <<cluster, pipeStatus, splits, outputs, bufStatus, owners,
                   result, query, failure>>

\* An event is from the split's current attempt, on the worker it was sent to.
Current(e) == /\ splits[e.split].status = "queued"
              /\ splits[e.split].worker = e.worker
              /\ splits[e.split].attempt = e.attempt

\* The sum of the sizes of the token sets f[k] for k in S (rows add up the
\* same way in the code).
RECURSIVE SumTokens(_, _)
SumTokens(f, S) ==
    IF S = {} THEN 0
    ELSE LET k == CHOOSE x \in S : TRUE
         IN Cardinality(f[k].tokens) + SumTokens(f, S \ {k})

\* Whether the available outputs of a Limit's gather b (in outs) hold at
\* least its Enough tokens. Trace validation replaces it (KostkaTrace.tla,
\* TraceHoldsEnough) with the code's answer: the code counts rows, which the
\* model leaves out.
HoldsEnough(b, outs) ==
    SumTokens(outs, {k \in DOMAIN outs : outs[k].buffer = b /\ outs[k].status = "available"}) >= Bufs[b].enough

\* Enough (Coordinator.enough): after a SplitDone of p, whose sink is a
\* Limit's gather, the gather's available outputs (in outs) hold at least
\* Enough tokens, so every pending split of p (in sp) that was never sent
\* (attempt 0) is skipped. The queued ones still run, and so do the pending
\* ones sent before: Recover may have put one back to make an output a
\* reader still needs, and a skipped split is never run again.
SkipForEnough(p, sp, outs) ==
    LET b == Pipes[p].sink
    IN IF b # NoBuffer /\ Bufs[b].enough # NoLimit /\ HoldsEnough(b, outs)
       THEN [j \in DOMAIN sp |-> IF sp[j].pipeline = p /\ sp[j].status = "pending" /\ sp[j].attempt = 0
                                 THEN [sp[j] EXCEPT !.status = "skipped"] ELSE sp[j]]
       ELSE sp

\* The coordinator takes a SplitDone of the current attempt
\* (Coordinator.splitDone): the split is done, its outputs are available on
\* its worker, the result's tokens are kept; when its sink is a Limit's
\* gather that holds enough, the pipeline's pending splits never sent are
\* skipped (SkipForEnough); when every split of the pipeline is done or
\* skipped, the pipeline is done.
AcceptDone(e) ==
    LET i == e.split
        p == splits[i].pipeline
        b == Pipes[p].sink
        keys == {<<i, o.part>> : o \in e.outs}
        made == [k \in keys |-> [buffer |-> b, status |-> "available", worker |-> e.worker,
                                 attempt |-> e.attempt,
                                 tokens |-> (CHOOSE o \in e.outs : o.part = k[2]).tokens]]
        outs == made @@ outputs
        sp == SkipForEnough(p, [splits EXCEPT ![i].status = "done"], outs)
        bs == IF b # NoBuffer /\ bufStatus[b] = "empty" THEN [bufStatus EXCEPT ![b] = "filling"] ELSE bufStatus
    IN /\ splits' = sp
       /\ result' = IF p = Root THEN result \cup {[split |-> i, attempt |-> e.attempt, tokens |-> e.result]}
                    ELSE result
       /\ IF pipeStatus[p] = "running" /\ \A j \in SplitIds : sp[j].pipeline = p => sp[j].status \in {"done", "skipped"}
          THEN Complete(p, pipeStatus, bs, outs)
          ELSE /\ outputs' = outs
               /\ bufStatus' = bs
               /\ UNCHANGED <<pipeStatus, store, cache, query>>
       /\ UNCHANGED <<workerUp, cluster, stops, owners, queue, failure>>

\* The coordinator takes a SplitFailed of the current attempt: with a lost
\* piece the split goes back to pending (blocked until the output is made
\* again); with an error the query fails.
AcceptFailed(e) ==
    /\ IF e.error = "lost"
       THEN /\ splits' = [splits EXCEPT ![e.split].status = "pending", ![e.split].worker = NoWorker]
            /\ UNCHANGED <<query, failure>>
       ELSE /\ splits' = [splits EXCEPT ![e.split].status = "failed"]
            /\ Fail(IF e.error = "missing" THEN "missing" ELSE "error")
    /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, outputs, bufStatus,
                   owners, queue, store, cache, result>>

\* Recovery from lineage (Coordinator.recover): every done split that made
\* an output that is not available and still needed runs again, and so on to
\* a fixpoint, since a split that runs again needs its own inputs. Its
\* pipeline runs again, and its buffer is filling again.
RECURSIVE Recover(_, _, _, _)
Recover(outs, sp, ps, bs) ==
    LET again == {k \in DOMAIN outs : /\ outs[k].status # "available"
                                      /\ sp[k[1]].status = "done"
                                      /\ Needed(k, sp)}
        ids == {k[1] : k \in again}
    IN IF again = {} THEN [splits |-> sp, pipes |-> ps, bufs |-> bs]
       ELSE Recover(outs,
              [i \in DOMAIN sp |-> IF i \in ids THEN [sp[i] EXCEPT !.status = "pending", !.worker = NoWorker] ELSE sp[i]],
              [p \in Pipelines |-> IF ps[p] = "done" /\ \E i \in ids : sp[i].pipeline = p THEN "running" ELSE ps[p]],
              [b \in Buffers |-> IF bs[b] \in {"sealed", "released"} /\ \E k \in again : outs[k].buffer = b
                                 THEN "filling" ELSE bs[b]])

\* The coordinator handles WorkerGone (Coordinator.workerGone), in four
\* parts: the splits queued on w go back to pending; the outputs it held are
\* lost; its partitions move to workers up (any of them); and the splits
\* that made lost outputs still needed run again. With no worker left, the
\* query fails.
HandleGone(w) ==
    LET up == UpWorkers \ {w}
        sp == [i \in SplitIds |-> IF splits[i].status = "queued" /\ splits[i].worker = w
                                  THEN [splits[i] EXCEPT !.status = "pending", !.worker = NoWorker]
                                  ELSE splits[i]]
        outs == [k \in DOMAIN outputs |-> IF outputs[k].worker = w /\ outputs[k].status = "available"
                                          THEN [outputs[k] EXCEPT !.status = "lost"]
                                          ELSE outputs[k]]
        mine == UNION {{<<x, y>> : y \in {z \in DOMAIN owners[x] : owners[x][z] = w}} : x \in Partitionings}
    IN /\ cluster' = [cluster EXCEPT ![w] = "gone"]
       /\ outputs' = outs
       /\ IF up = {}
          THEN /\ splits' = sp
               /\ Fail("no worker")
               /\ UNCHANGED <<pipeStatus, bufStatus, owners>>
          ELSE LET r == Recover(outs, sp, pipeStatus, bufStatus)
               IN /\ splits' = r.splits
                  /\ pipeStatus' = r.pipes
                  /\ bufStatus' = r.bufs
                  /\ \E to \in OwnerChoices(mine, up) :
                       owners' = [x \in Partitionings |-> [y \in DOMAIN owners[x] |->
                                    IF <<x, y>> \in mine THEN to[<<x, y>>] ELSE owners[x][y]]]
                  /\ UNCHANGED <<query, failure>>
       /\ UNCHANGED <<workerUp, stops, queue, store, cache, result>>

\* Receive(e): the coordinator takes an event from its inbox (any of them:
\* the simulation delivers events in the order of their simulated time, not
\* the order they were sent), and handles it as Coordinator.on does. Events
\* of an old attempt, or from a worker that is gone, change nothing.
Receive(e) ==
    /\ query = "running"
    /\ e \in inbox
    /\ IF UrgentPending THEN Urgent(e) ELSE ~ReadyPending
    /\ inbox' = inbox \ {e}
    /\ CASE e.type = "WorkerGone" /\ cluster[e.worker] = "up" -> HandleGone(e.worker)
         [] e.type = "SplitDone" /\ cluster[e.worker] = "up" /\ Current(e) -> AcceptDone(e)
         [] e.type = "SplitFailed" /\ cluster[e.worker] = "up" /\ Current(e) -> AcceptFailed(e)
         [] OTHER -> UNCHANGED <<workerUp, cluster, stops, pipeStatus, splits, outputs,
                                 bufStatus, owners, queue, store, cache, result, query, failure>>

\* The query is over, done or failed: nothing more happens, as SimExecution
\* stops stepping. (What is still queued or in the inbox does not matter.)
Over ==
    /\ query # "running"
    /\ UNCHANGED vars

\* The steps that must happen when they can: everything but a node stopping
\* and a split failing with an error.
Progress ==
    \/ \E p \in Pipelines : Ready(p)
    \/ \E e \in inbox : Receive(e)
    \* Idle is in each of these steps too; asking it once first only saves
    \* TLC from trying each step when the coordinator has something to do
    \* first.
    \/ /\ Idle
       /\ \/ \E w \in Workers : Start(w)
          \/ \E w \in Workers : \E j \in RunningOn(w) : Finish(w, j)
          \/ \E i \in SplitIds, w \in Workers : Dispatch(i, w)
          \/ \E p \in Pipelines, w \in Workers :
               /\ ~ReadsFiles(p)
               /\ \E y \in PartitionsOf(Bufs[SourceBuffer(p)].partitioning) : Move(p, y, w)

Next ==
    \/ Progress
    \/ \E w \in Workers : \E j \in RunningOn(w) : RunFails(w, j)
    \/ \E n \in Workers : StopNode(n)
    \/ Over

Spec == Init /\ [][Next]_vars /\ WF_vars(Progress)

-----------------------------------------------------------------------------
(* The properties. *)

\* Every variable has the shape it should.
TypeOK ==
    /\ workerUp \in [Workers -> BOOLEAN]
    /\ cluster \in [Workers -> {"up", "gone"}]
    /\ stops \in 0..MaxStops
    /\ pipeStatus \in [Pipelines -> {"waiting", "running", "done"}]
    /\ splits \in Seq(SplitRecords)
    /\ DOMAIN outputs \subseteq OutputKeys
    /\ \A k \in DOMAIN outputs : outputs[k] \in OutputRecords
    /\ bufStatus \in [Buffers -> {"empty", "filling", "sealed", "released"}]
    /\ \A x \in Partitionings : owners[x] \in [PartitionsOf(x) -> Workers \cup {NoWorker}]
    /\ queue \in [Workers -> Seq(Entries)]
    /\ store \in [Workers -> SUBSET Pieces]
    /\ cache \in [Workers -> SUBSET [pipeline : Pipelines, buffer : Buffers, part : Nat]]
    /\ inbox \subseteq Events
    /\ result \subseteq [split : Nat \ {0}, attempt : Nat \ {0}, tokens : SUBSET FileTokens]
    /\ query \in {"running", "done", "failed"}
    /\ failure \in {"none", "error", "missing", "no worker"}

\* No split of the result pipeline reports twice, and no token is in the
\* result twice. Catches a coordinator that takes a SplitDone it should
\* ignore (an old attempt, a gone worker), or runs a result split again.
NoDuplicateResult ==
    \A r, q \in result :
        r # q => /\ r.split # q.split
                 /\ r.tokens \cap q.tokens = {}

\* Pipelines whose rows flow to the result as a stream: the result
\* pipeline, and every pipeline whose buffer such a pipeline reads as its
\* source.
RECURSIVE Streams(_)
Streams(p) == IF Pipes[p].sink = NoBuffer THEN TRUE
              ELSE \E c \in Bufs[Pipes[p].sink].consumers :
                     SourceBuffer(c) = Pipes[p].sink /\ Streams(c)

\* The tokens the result must hold: the files of the scans on its stream
\* path that were made into splits (a runtime filter may rule some out).
Expected == {splits[i].file : i \in {j \in SplitIds : ReadsFiles(splits[j].pipeline)
                                                     /\ Streams(splits[j].pipeline)}}

\* The plan has a Limit: a buffer with Enough.
Limited == \E b \in Buffers : Bufs[b].enough # NoLimit

\* When the query is done and its plan has no Limit, the result holds every
\* token of its scans exactly once. Catches lost data (an output lost and
\* never made again, a split skipped) and duplicated data (an output made
\* twice and read twice). With a Limit, splits may be skipped on purpose:
\* EnoughRows says what must hold then.
ExactlyOnce ==
    query = "done" /\ ~Limited =>
        /\ UNION {r.tokens : r \in result} = Expected
        /\ NoDuplicateResult

\* When the query is done and its plan has a Limit, the result holds no
\* token twice, only tokens of its scans, and at least Enough of them (or all
\* of them, when there are fewer). The tokens stand for rows, so the
\* Limit gets enough rows to cut from. Catches a gather that skips splits
\* before it holds enough (it counts too many tokens, or counts too early).
EnoughRows ==
    query = "done" /\ Limited =>
        LET got == UNION {r.tokens : r \in result}
            enough == Bufs[CHOOSE b \in Buffers : Bufs[b].enough # NoLimit].enough
        IN /\ NoDuplicateResult
           /\ got \subseteq Expected
           /\ Cardinality(got) >= IF enough < Cardinality(Expected) THEN enough ELSE Cardinality(Expected)

\* A split is sent to a worker (AddSplits) only when every output it reads,
\* as a stream or whole, is available, and every buffer it reads whole is
\* complete (its producer is done); and it is sent where each output is now:
\* the worker holding it and the attempt that made it. So a split that runs
\* reads only outputs of their latest attempt, or fails with lost. Catches a
\* dispatch of a blocked split, and one that gives a split an old place of an
\* output made again. An action property: it is about the step that sends.
SentReadsAvailable ==
    \A i \in SplitIds :
        splits[i].status = "pending" /\ splits'[i].status = "queued" =>
            LET s == splits[i]
                q == queue'[splits'[i].worker]
                e == q[Len(q)]
            IN /\ \A k \in s.reads \cup WholeKeys(s) : outputs[k].status = "available"
               /\ \A wi \in Pipes[s.pipeline].wholeInputs :
                    pipeStatus[Bufs[wi.buffer].producer] = "done"
               /\ e.split = i
               /\ {r.key : r \in e.refs} = s.reads
               /\ {r.key : r \in e.whole} = WholeKeys(s)
               /\ \A r \in e.refs \cup e.whole :
                    /\ outputs[r.key].worker = r.holder
                    /\ outputs[r.key].attempt = r.attempt
ReadsAvailable == [][SentReadsAvailable]_vars

\* The tokens that flow into buffer b: those its producer reads as a stream,
\* back to the files of a scan that were made into splits (a runtime filter
\* may rule some out) and not skipped (for a Limit).
RECURSIVE TokensInto(_)
TokensInto(b) ==
    LET p == Bufs[b].producer
    IN IF ReadsFiles(p)
       THEN {splits[i].file : i \in {j \in SplitIds : splits[j].pipeline = p /\ splits[j].status # "skipped"}}
       ELSE TokensInto(SourceBuffer(p))

\* Every split a worker was sent that reads a buffer whole was given all of
\* the partition it reads: the outputs it was sent hold exactly the tokens
\* the buffer's producer sends to that partition. (A split that runs reads
\* exactly what it was sent, or fails.) Catches a build side read before it
\* is complete (its producer still running), or a split given the outputs of
\* another partition.
WholeInputsComplete ==
    \A w \in Workers :
        \A j \in DOMAIN queue[w] :
            LET e == queue[w][j]
            IN \A wi \in Pipes[e.pipeline].wholeInputs :
                 UNION {outputs[r.key].tokens : r \in {x \in e.whole : outputs[x.key].buffer = wi.buffer}}
                   = {t \in TokensInto(wi.buffer) : PartOf(wi.buffer, t) = WholePart(splits[e.split], wi)}

\* While the query runs, an output that is not available (lost with its
\* worker, or released) and that someone still needs is being made again:
\* the split that made it is pending or queued. So a buffer is released
\* only when every reader is done with it, and when a reader runs again
\* (recovery through several pipelines), each released output it needs is
\* made again from lineage. Catches a buffer released while a reader still
\* runs, and a recovery that stops short of the scans.
ReleasedNotNeeded ==
    query = "running" =>
        \A k \in DOMAIN outputs :
            outputs[k].status # "available" /\ Needed(k, splits) =>
                splits[k[1]].status \in {"pending", "queued"}

\* A pending split that reads a buffer whole, whose producer is done, finds
\* every output of the partition it reads available. So in Blocked the
\* check of those outputs is a second guard, implied by the check of the
\* producer: Recover runs the producer of a lost or released output again
\* in the step that finds it (when it is still needed, as it is here). A
\* mutation of the output check alone can't be caught for this reason;
\* this invariant states it, so that TLC checks it instead of an argument.
WholeReadsWait ==
    \A i \in SplitIds :
        splits[i].status = "pending" =>
            \A wi \in Pipes[splits[i].pipeline].wholeInputs :
                pipeStatus[Bufs[wi.buffer].producer] = "done" =>
                    \A k \in OutputsOf(wi.buffer, WholePart(splits[i], wi)) :
                        outputs[k].status = "available"

\* Partition y of partitioning x is in use: a split of it is pending or
\* queued.
InUse(x, y) ==
    \E i \in SplitIds :
        /\ ~ReadsFiles(splits[i].pipeline)
        /\ Bufs[SourceBuffer(splits[i].pipeline)].partitioning = x
        /\ splits[i].partition = y
        /\ splits[i].status \in {"pending", "queued"}

\* While the query runs, every partition in use has one owner, a worker the
\* coordinator sees up, and its queued splits are on that owner. Catches a
\* gone worker's partitions left where they were (its splits could never
\* run), and two workers running splits of one partition (each would build
\* its own hash table, and a move of a started partition).
OneOwner ==
    query = "running" =>
        \A x \in Partitionings : \A y \in PartitionsOf(x) :
            InUse(x, y) =>
                /\ owners[x][y] \in Workers
                /\ cluster[owners[x][y]] = "up"
                /\ \A i \in SplitIds :
                     /\ ~ReadsFiles(splits[i].pipeline)
                     /\ Bufs[SourceBuffer(splits[i].pipeline)].partitioning = x
                     /\ splits[i].partition = y
                     /\ splits[i].status = "queued"
                     => splits[i].worker = owners[x][y]

\* No worker ever holds more than QueueDepth splits, of all pipelines
\* together, in its queue or as the coordinator counts them. Catches a
\* dispatch that does not count what is already queued (of every pipeline),
\* or forgets a split that went back.
QueuesBounded ==
    \A w \in Workers :
        /\ Len(queue[w]) <= QueueDepth
        /\ Cardinality(QueuedOn(w)) <= QueueDepth

\* No worker ever runs more than Cores splits at once. Catches a worker that
\* starts a split while every core runs one.
CoresBounded ==
    \A w \in Workers : Cardinality(RunningOn(w)) <= Cores

\* The query ends: done if a node stays up and no split failed with an error;
\* failed otherwise. Catches a query that gets stuck (a split blocked
\* forever, a pipeline never ready) or a piece freed while a split reads it.
Terminates ==
    <>(\/ query = "done"
       \/ query = "failed" /\ failure = "error"
       \/ query = "failed" /\ failure = "no worker" /\ \A w \in Workers : ~workerUp[w])

=============================================================================
