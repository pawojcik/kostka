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
(* This slice models pipelines that read files or a buffer's outputs and   *)
(* write to a buffer or the result. Whole inputs (build sides), moving an  *)
(* idle worker's partition, a Limit's Enough and runtime filters are in    *)
(* the constants' shape but not yet in the steps: the ASSUMEs below say so.*)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
    \* The workers, and the node each is on. Stopping a node stops all its
    \* workers, as in sim.ts.
    Workers, NodeOf,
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
    \* Splits queued per worker and pipeline at most.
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
Nodes == {NodeOf[w] : w \in Workers}
Range(s) == {s[i] : i \in DOMAIN s}

ReadsFiles(p) == Pipes[p].source.buffer = NoBuffer
SourceBuffer(p) == Pipes[p].source.buffer
Partitionings == {Bufs[b].partitioning : b \in Buffers}
PartitionsOf(x) == 0..(Bufs[CHOOSE b \in Buffers : Bufs[b].partitioning = x].n - 1)
\* The pipeline whose sink is the result.
Root == CHOOSE p \in Pipelines : Pipes[p].sink = NoBuffer
FileTokens == UNION {Range(Pipes[p].source.files) : p \in Pipelines}

ASSUME QueueDepth \in Nat \ {0} /\ MaxStops \in Nat /\ Errors \in BOOLEAN
ASSUME \E p \in Pipelines : Pipes[p].sink = NoBuffer
ASSUME \A b \in Buffers : \A c \in Buffers :
         Bufs[b].partitioning = Bufs[c].partitioning => Bufs[b].n = Bufs[c].n
\* Not in this slice yet: whole inputs, a Limit's Enough, runtime filters.
ASSUME \A p \in Pipelines : Pipes[p].wholeInputs = {} /\ ~Pipes[p].filtered
ASSUME \A b \in Buffers : Bufs[b].enough = NoLimit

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
    queue,       \* worker -> pipeline -> the splits it was sent, in order
    store,       \* worker -> the pieces it holds: [buffer, key, attempt, tokens]
    inbox,       \* the events sent to the coordinator and not handled yet
    result,      \* the result pipeline's reports the coordinator took: a set of
                 \* [split, attempt, tokens] (a set, not a sequence: the order
                 \* they came in does not matter, and keeping it would only
                 \* multiply the states)
    query,       \* "running", "done" or "failed"
    failure      \* why it failed: "none", "error" (a split's), "missing" (a
                 \* piece a split read was not there), or "no worker"

vars == <<workerUp, cluster, stops, pipeStatus, splits, outputs, bufStatus,
          owners, queue, store, inbox, result, query, failure>>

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
Entries == [split : Nat \ {0}, attempt : Nat \ {0}, refs : SUBSET Refs]
Pieces == [buffer : Buffers, key : OutputKeys, attempt : Nat \ {0}, tokens : SUBSET FileTokens]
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

\* The splits of p queued on w, as the coordinator counts them: a split whose
\* SplitDone is on its way still counts.
QueuedOn(p, w) == {i \in SplitIds : splits[i].pipeline = p
                                    /\ splits[i].status = "queued"
                                    /\ splits[i].worker = w}

\* A pending split is blocked when an output it reads is not available
\* (Coordinator.blocked).
Blocked(i) == \E k \in splits[i].reads : outputs[k].status # "available"

\* The partition token t goes to in buffer b.
PartOf(b, t) == IF Bufs[b].mode = "shuffle" THEN Part[t] ELSE 0

\* Every way to cut the set S into non-empty groups.
Cuts(S) == {P \in SUBSET ((SUBSET S) \ {{}}) :
              /\ UNION P = S
              /\ \A x, y \in P : x # y => x \cap y = {}}

\* A sequence of the elements of a finite set, in a fixed order.
SetToSeq(S) == CHOOSE f \in [1..Cardinality(S) -> S] : \A i, j \in DOMAIN f : i # j => f[i] # f[j]

NewSplit(p, file, part, reads) ==
    [pipeline |-> p, file |-> file, partition |-> part, reads |-> reads,
     status |-> "pending", worker |-> NoWorker, attempt |-> 0]

\* The outputs of buffer b in partition part, as the coordinator knows them.
OutputsOf(b, part) == {k \in DOMAIN outputs : outputs[k].buffer = b /\ k[2] = part}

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

\* The possible splits of a pipeline when it becomes ready
\* (Coordinator.makeSplits): one per file, or cut from its input's outputs.
SplitChoices(p) ==
    IF ReadsFiles(p)
    THEN {[i \in DOMAIN Pipes[p].source.files |-> NewSplit(p, Pipes[p].source.files[i], 0, {})]}
    ELSE BufferSplits(p, 0, Bufs[SourceBuffer(p)].n - 1)

\* Who still needs output k (Coordinator.needed): a reader that has not
\* started, or a pending or queued split that reads it.
Needed(k, sp) ==
    LET b == outputs[k].buffer
    IN \E c \in Bufs[b].consumers :
         \/ pipeStatus[c] = "waiting"
         \/ \E i \in DOMAIN sp : /\ sp[i].pipeline = c
                                 /\ sp[i].status \in {"pending", "queued"}
                                 /\ k \in sp[i].reads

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
    /\ queue = [w \in Workers |-> [p \in Pipelines |-> <<>>]]
    /\ store = [w \in Workers |-> {}]
    /\ inbox = {}
    /\ result = {}
    /\ query = "running"
    /\ failure = "none"

\* Ready(p): the pipelines p depends on are done; its splits are made, and
\* partitions of its input with no live owner get one (any worker up). With
\* no splits, it is done at once.
Ready(p) ==
    /\ Acting
    /\ pipeStatus[p] = "waiting"
    /\ \A d \in Pipes[p].dependsOn : pipeStatus[d] = "done"
    /\ \E new \in SplitChoices(p) :
         /\ splits' = splits \o new
         /\ IF ReadsFiles(p) THEN UNCHANGED owners
            ELSE LET x == Bufs[SourceBuffer(p)].partitioning
                     parts == {new[i].partition : i \in DOMAIN new}
                     todo == {y \in parts : owners[x][y] = NoWorker \/ cluster[owners[x][y]] # "up"}
                 IN \E f \in [todo -> UpWorkers] :
                      owners' = [owners EXCEPT ![x] = [y \in DOMAIN owners[x] |-> IF y \in todo THEN f[y] ELSE owners[x][y]]]
         /\ IF new = <<>>
            THEN Complete(p, pipeStatus, bufStatus, outputs)
            ELSE /\ pipeStatus' = [pipeStatus EXCEPT ![p] = "running"]
                 /\ UNCHANGED <<bufStatus, outputs, store, query>>
    /\ UNCHANGED <<workerUp, cluster, stops, queue, inbox, result, failure>>

\* Dispatch(i, w): split i is pending and not blocked; w is up, owns its
\* partition (or i reads a file), and has room. It runs with attempt + 1;
\* AddSplits reaches w at once, with where the outputs it reads are now.
Dispatch(i, w) ==
    LET s == splits[i]
        p == s.pipeline
    IN /\ Acting
       /\ s.status = "pending"
       /\ pipeStatus[p] = "running"
       /\ ~Blocked(i)
       /\ cluster[w] = "up"
       /\ IF ReadsFiles(p) THEN TRUE
          ELSE owners[Bufs[SourceBuffer(p)].partitioning][s.partition] = w
       /\ Cardinality(QueuedOn(p, w)) < QueueDepth
       /\ splits' = [splits EXCEPT ![i].status = "queued", ![i].worker = w,
                                   ![i].attempt = @ + 1]
       /\ queue' = [queue EXCEPT ![w][p] = Append(@,
                      [split |-> i, attempt |-> s.attempt + 1,
                       refs |-> {[key |-> k, holder |-> outputs[k].worker,
                                  attempt |-> outputs[k].attempt] : k \in s.reads}])]
       /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, outputs, bufStatus,
                      owners, store, inbox, result, query, failure>>

\* Run(w, p): worker w runs the head of its queue for p. If a piece it reads
\* is on a worker that is gone, it sends SplitFailed (lost). Otherwise it
\* sends SplitDone with its outputs' tokens, by partition, and keeps them as
\* pieces.
Run(w, p) ==
    /\ Acting
    /\ workerUp[w]
    /\ queue[w][p] # <<>>
    /\ LET e == Head(queue[w][p])
           s == splits[e.split]
           found(r) == {x \in store[r.holder] : x.key = r.key /\ x.attempt = r.attempt}
           tokens == IF ReadsFiles(p) THEN {s.file}
                     ELSE UNION {x.tokens : x \in UNION {found(r) : r \in e.refs}}
           b == Pipes[p].sink
           outs == IF b = NoBuffer THEN {}
                   ELSE {[part |-> x, tokens |-> {t \in tokens : PartOf(b, t) = x}] :
                           x \in {PartOf(b, t) : t \in tokens}}
       IN /\ queue' = [queue EXCEPT ![w][p] = Tail(@)]
          /\ CASE \E r \in e.refs : ~workerUp[r.holder] ->
                    /\ inbox' = inbox \cup {SplitFailed(w, e.split, e.attempt, "lost")}
                    /\ UNCHANGED store
               [] \E r \in e.refs : found(r) = {} ->
                    \* a piece was freed while a split still reads it
                    /\ inbox' = inbox \cup {SplitFailed(w, e.split, e.attempt, "missing")}
                    /\ UNCHANGED store
               [] OTHER ->
                    /\ inbox' = inbox \cup {SplitDone(w, e.split, e.attempt, outs,
                                              IF b = NoBuffer THEN tokens ELSE {})}
                    /\ store' = [store EXCEPT ![w] = @ \cup
                                   {[buffer |-> b, key |-> <<e.split, o.part>>,
                                     attempt |-> e.attempt, tokens |-> o.tokens] : o \in outs}]
    /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, splits, outputs,
                   bufStatus, owners, result, query, failure>>

\* RunFails(w, p): the split fails with an error (it stands for running out
\* of memory). Not fair: it may never happen.
RunFails(w, p) ==
    /\ Errors
    /\ Acting
    /\ workerUp[w]
    /\ queue[w][p] # <<>>
    /\ LET e == Head(queue[w][p])
       IN /\ queue' = [queue EXCEPT ![w][p] = Tail(@)]
          /\ inbox' = inbox \cup {SplitFailed(w, e.split, e.attempt, "error")}
    /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, splits, outputs,
                   bufStatus, owners, store, result, query, failure>>

\* StopNode(n): node n stops, at most MaxStops times, while the query runs.
\* Its workers lose their queues and pieces, the events they sent that are
\* still in the inbox are lost, and a WorkerGone per worker is sent.
StopNode(n) ==
    LET gone == {w \in Workers : NodeOf[w] = n}
    IN /\ Acting
       /\ stops < MaxStops
       /\ \E w \in gone : workerUp[w]
       /\ stops' = stops + 1
       /\ workerUp' = [w \in Workers |-> IF w \in gone THEN FALSE ELSE workerUp[w]]
       /\ queue' = [w \in Workers |-> IF w \in gone THEN [p \in Pipelines |-> <<>>] ELSE queue[w]]
       /\ store' = [w \in Workers |-> IF w \in gone THEN {} ELSE store[w]]
       /\ inbox' = {e \in inbox : e.worker \notin gone} \cup {WorkerGone(w) : w \in gone}
       /\ UNCHANGED <<cluster, pipeStatus, splits, outputs, bufStatus, owners,
                      result, query, failure>>

\* An event is from the split's current attempt, on the worker it was sent to.
Current(e) == /\ splits[e.split].status = "queued"
              /\ splits[e.split].worker = e.worker
              /\ splits[e.split].attempt = e.attempt

\* The coordinator takes a SplitDone of the current attempt
\* (Coordinator.splitDone): the split is done, its outputs are available on
\* its worker, the result's tokens are kept; when every split of the
\* pipeline is done, the pipeline is done.
AcceptDone(e) ==
    LET i == e.split
        p == splits[i].pipeline
        b == Pipes[p].sink
        sp == [splits EXCEPT ![i].status = "done"]
        keys == {<<i, o.part>> : o \in e.outs}
        made == [k \in keys |-> [buffer |-> b, status |-> "available", worker |-> e.worker,
                                 attempt |-> e.attempt,
                                 tokens |-> (CHOOSE o \in e.outs : o.part = k[2]).tokens]]
        outs == made @@ outputs
        bs == IF b # NoBuffer /\ bufStatus[b] = "empty" THEN [bufStatus EXCEPT ![b] = "filling"] ELSE bufStatus
    IN /\ splits' = sp
       /\ result' = IF p = Root THEN result \cup {[split |-> i, attempt |-> e.attempt, tokens |-> e.result]}
                    ELSE result
       /\ IF pipeStatus[p] = "running" /\ \A j \in SplitIds : sp[j].pipeline = p => sp[j].status \in {"done", "skipped"}
          THEN Complete(p, pipeStatus, bs, outs)
          ELSE /\ outputs' = outs
               /\ bufStatus' = bs
               /\ UNCHANGED <<pipeStatus, store, query>>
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
                   owners, queue, store, result>>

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
                  /\ \E to \in [mine -> up] :
                       owners' = [x \in Partitionings |-> [y \in DOMAIN owners[x] |->
                                    IF <<x, y>> \in mine THEN to[<<x, y>>] ELSE owners[x][y]]]
                  /\ UNCHANGED <<query, failure>>
       /\ UNCHANGED <<workerUp, stops, queue, store, result>>

\* Receive(e): the coordinator takes an event from its inbox (any of them:
\* the simulation delivers events in the order of their simulated time, not
\* the order they were sent), and handles it as Coordinator.on does. Events
\* of an old attempt, or from a worker that is gone, change nothing.
Receive(e) ==
    /\ query = "running"
    /\ e \in inbox
    /\ UrgentPending => Urgent(e)
    /\ inbox' = inbox \ {e}
    /\ CASE e.type = "WorkerGone" /\ cluster[e.worker] = "up" -> HandleGone(e.worker)
         [] e.type = "SplitDone" /\ cluster[e.worker] = "up" /\ Current(e) -> AcceptDone(e)
         [] e.type = "SplitFailed" /\ cluster[e.worker] = "up" /\ Current(e) -> AcceptFailed(e)
         [] OTHER -> UNCHANGED <<workerUp, cluster, stops, pipeStatus, splits, outputs,
                                 bufStatus, owners, queue, store, result, query, failure>>

\* The query is over, done or failed: nothing more happens, as SimExecution
\* stops stepping. (What is still queued or in the inbox does not matter.)
Over ==
    /\ query # "running"
    /\ UNCHANGED vars

\* The steps that must happen when they can: everything but a node stopping
\* and a split failing with an error.
Progress ==
    \/ \E p \in Pipelines : Ready(p)
    \/ \E i \in SplitIds, w \in Workers : Dispatch(i, w)
    \/ \E w \in Workers, p \in Pipelines : Run(w, p)
    \/ \E e \in inbox : Receive(e)

Next ==
    \/ Progress
    \/ \E w \in Workers, p \in Pipelines : RunFails(w, p)
    \/ \E n \in Nodes : StopNode(n)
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
    /\ queue \in [Workers -> [Pipelines -> Seq(Entries)]]
    /\ store \in [Workers -> SUBSET Pieces]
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

\* When the query is done, the result holds every token of its scans
\* exactly once. Catches lost data (an output lost and never made again, a
\* split skipped) and duplicated data (an output made twice and read twice).
ExactlyOnce ==
    query = "done" =>
        /\ UNION {r.tokens : r \in result} = Expected
        /\ NoDuplicateResult

\* No worker ever holds more than QueueDepth splits of one pipeline, in its
\* queue or as the coordinator counts them. Catches a dispatch that does not
\* count what is already queued, or forgets a split that went back.
QueuesBounded ==
    \A w \in Workers, p \in Pipelines :
        /\ Len(queue[w][p]) <= QueueDepth
        /\ Cardinality(QueuedOn(p, w)) <= QueueDepth

\* The query ends: done if a node stays up and no split failed with an error;
\* failed otherwise. Catches a query that gets stuck (a split blocked
\* forever, a pipeline never ready) or a piece freed while a split reads it.
Terminates ==
    <>(\/ query = "done"
       \/ query = "failed" /\ failure = "error"
       \/ query = "failed" /\ failure = "no worker" /\ \A w \in Workers : ~workerUp[w])

=============================================================================
