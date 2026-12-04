------------------------------ MODULE KostkaTrace ------------------------------
(***************************************************************************)
(* Trace validation: TLC checks that runs of the real code are behaviours *)
(* of the model in KostkaProtocol.tla.                                     *)
(*                                                                         *)
(* tools/tla.mjs runs queries on the simulated cluster, exports each run's *)
(* trace (src/engines/kostka/trace.ts), and turns each step of its history *)
(* into the model's steps (tools/tla-traces.ts): a split a worker ran is a *)
(* Start at its record, and a Finish right before the record that takes   *)
(* its event (or the stop that loses it), so splits a worker runs at once *)
(* on its cores run at once here too; a node stopped is a StopNode, with  *)
(* the copies the code's prefetch had taken from it; a coordinator        *)
(* decision is a Receive of the event it handled, then a Dispatch (or     *)
(* Move) per split it sent, or a Ready with the splits it made. It writes *)
(* them, with the plan as the model's constants, into a module that       *)
(* extends this one (.cache/tla/traces/Trace_<query>.tla): Traces is a    *)
(* sequence of traces, each a sequence of steps.                           *)
(*                                                                         *)
(* The behaviour below picks a trace (tr) and follows it one step at a    *)
(* time (l is the step it is at). Each step is the model's action, with   *)
(* the choices the code made: which split goes to which worker, the       *)
(* splits made, the partition owners, and then checks that the action did *)
(* what the code did (the split is queued with that attempt, the event    *)
(* was a SplitDone, the outputs are where the code says). TLC prints      *)
(* <<"took", tr, l>> for each step taken, and <<"accepted", tr>> when all *)
(* are. When no action of the model can take a step, the trace is         *)
(* rejected there, and tools/tla.mjs names the step of the history it     *)
(* came from (see Diagnose for how it says why).                          *)
(***************************************************************************)
EXTENDS KostkaProtocol

CONSTANT Traces

VARIABLES
    tr,  \* the trace being followed: a number in DOMAIN Traces
    l    \* the step of it to take next; Len(Traces[tr]) + 1 when all are taken

\* Traces, as a value TLC computes once. TLC evaluates a definition that
\* replaces a constant (Traces <- TTraces, in Trace_<query>.cfg) every time
\* the constant is read: with a trace of hundreds of steps written out, that
\* made each step take a second. A definition with no arguments and no
\* variables is computed once, when TLC starts.
TheTraces == Traces

Step == TheTraces[tr][l]

\* The partition owners as triples <<partitioning, partition, worker>>,
\* leaving out partitions with no owner: how a trace's records give them.
OwnerTriples(o) == UNION {{<<x, y, o[x][y]>> : y \in {z \in PartitionsOf(x) : o[x][z] # NoWorker}} : x \in Partitionings}

\* Where the outputs a split reads are: <<split, partition, worker>>, as the
\* pieces AddSplits sends.
Places(keys) == {<<k[1], k[2], outputs[k].worker>> : k \in keys}

\* The outputs of a split's run: the partitions the code's SplitDone wrote
\* to, each with every token it read. It replaces Outs (Trace_<query>.cfg):
\* which partitions a file's rows go to depends on the rows, which the
\* model leaves out. (So the tokens of a trace say nothing of what reaches
\* the result: the properties about tokens are checked on MC*.cfg only.)
TraceOuts(b, i, a, tokens) ==
    IF b = NoBuffer THEN {} ELSE {[part |-> x, tokens |-> tokens] : x \in Step.parts}

\* The owners the code gave the partitions in todo, if they are among the
\* workers in up: the step's record says who owns each partition after it.
\* It replaces OwnerChoices (Trace_<query>.cfg), which would try every way.
\* A step whose record gives no owners leaves the choice free.
TraceOwnerChoices(todo, up) ==
    IF "owners" \notin DOMAIN Step THEN [todo -> up]
    ELSE IF \A k \in todo : \E o \in Step.owners : o[1] = k[1] /\ o[2] = k[2] /\ o[3] \in up
         THEN {[k \in todo |-> (CHOOSE o \in Step.owners : o[1] = k[1] /\ o[2] = k[2])[3]]}
         ELSE {}

\* Whether a Limit's gather holds enough after the SplitDone being taken:
\* the code's answer, from the record that took it (Step.enough: the code
\* skipped the splits never sent then). It replaces HoldsEnough
\* (Trace_<query>.cfg): the code counts rows, and a trace's tokens say
\* nothing of them.
TraceHoldsEnough(b, outs) == Step.kind = "receive" /\ Step.enough

\* What the splits of other workers prefetched from node n before it
\* stopped, as the code's prefetch did: of what the model says they could
\* have (Prefetchable), a split a core runs read it all (in the code it ran
\* before the stop), and a queued split has a copy of an output if the
\* stop's record says so (Step.copies: <<worker, split, attempt, output's
\* split, output's partition>>).
TracePrefetchable(n) ==
    {u \in Prefetchable(n) :
        LET e == queue[u[1]][u[2]]
        IN e.running \/ <<u[1], e.split, e.attempt, u[3].key[1], u[3].key[2]>> \in Step.copies}

\* The one choice the code made at a stop. It replaces PrefetchChoices
\* (Trace_<query>.cfg), which would try every choice at each stop of a
\* trace and follow the trace once per choice. A copy the code had that the
\* model says could not be prefetched (no queued split of that worker reads
\* that output on n) leaves no choice: the trace is rejected at the stop.
TracePrefetchChoices(n) ==
    IF \A c \in Step.copies :
         \E u \in Prefetchable(n) :
           LET e == queue[u[1]][u[2]]
           IN <<u[1], e.split, e.attempt, u[3].key[1], u[3].key[2]>> = c /\ ~e.running
    THEN {TracePrefetchable(n)}
    ELSE {}

\* A node stops, and the events it loses are the ones the code lost.
StopStep(st) ==
    /\ StopNode(st.node)
    /\ {<<e.type, e.worker, e.split, e.attempt>> : e \in inbox \ inbox'} = st.lost

\* A pipeline is ready, with the splits the code made, numbered as the code
\* numbered them.
ReadyStep(st) ==
    /\ Acting
    /\ CanReady(st.pipeline)
    /\ st.first = Len(splits) + 1
    /\ IsSplitChoice(st.pipeline, st.splits)
    /\ ReadyWith(st.pipeline, st.splits)

\* A split goes to a worker: by Dispatch when the worker owns its partition
\* (or it reads a file), else by Move. It is queued there with the code's
\* attempt, and it reads outputs where the code's AddSplits says they are.
DispatchStep(st) ==
    LET i == st.split
        w == st.worker
        p == splits[i].pipeline
    IN /\ i \in SplitIds
       /\ IF ReadsFiles(p) THEN Dispatch(i, w)
          ELSE IF owners[Bufs[SourceBuffer(p)].partitioning][splits[i].partition] = w
               THEN Dispatch(i, w)
               ELSE Move(p, splits[i].partition, w)
       /\ splits'[i].status = "queued"
       /\ splits'[i].worker = w
       /\ splits'[i].attempt = st.attempt
       /\ Places(splits[i].reads) = st.refs
       /\ Places(WholeKeys(splits[i])) = st.whole

\* A core of a worker starts the code's split and attempt: the oldest in
\* its queue that is not running.
StartStep(st) ==
    LET w == st.worker
    IN /\ Start(w)
       /\ \E j \in DOMAIN queue[w] :
            /\ ~queue[w][j].running /\ queue'[w][j].running
            /\ queue[w][j].split = st.split /\ queue[w][j].attempt = st.attempt

\* A running split of a worker ends: the code's split and attempt, and it
\* sends the event the code's worker sent.
RunStep(st) ==
    LET w == st.worker
    IN /\ \E j \in RunningOn(w) :
            /\ queue[w][j].split = st.split
            /\ queue[w][j].attempt = st.attempt
            /\ queue[w][j].pipeline = st.pipeline
            /\ IF st.outcome = "error" THEN RunFails(w, j) ELSE Finish(w, j)
       /\ \E e \in inbox' \ inbox :
            /\ e.worker = w /\ e.split = st.split /\ e.attempt = st.attempt
            /\ IF st.outcome = "done" THEN e.type = "SplitDone"
               ELSE e.type = "SplitFailed" /\ e.error = st.outcome

\* The coordinator takes the event the code's coordinator handled, and
\* acts on it: a WorkerGone marks the worker gone, a SplitDone makes the
\* split done, a SplitFailed puts it back to pending (lost) or fails it.
\* (The code makes a step only of an event that changes something: sim.ts
\* asserts it.)
ReceiveStep(st) ==
    \E e \in inbox :
        /\ e.type = st.type /\ e.worker = st.worker
        /\ e.split = st.split /\ e.attempt = st.attempt
        /\ Receive(e)
        /\ CASE e.type = "WorkerGone" -> cluster'[e.worker] = "gone"
             [] e.type = "SplitDone" -> splits'[e.split].status = "done"
             [] OTHER -> splits'[e.split].status = IF e.error = "lost" THEN "pending" ELSE "failed"

\* What a decision of the code says happened, checked on the state the
\* steps before made (no model step: Complete and SkipForEnough are part of
\* the Receive or Ready that caused them).
CheckStep(st) ==
    /\ CASE st.what = "pipeline_done" ->
              /\ pipeStatus[st.pipeline] = "done"
              /\ \A b \in st.released : bufStatus[b] = "released"
              /\ st.released # {} => st.releasedTo = UpWorkers
         [] st.what = "enough" ->
              \A i \in SplitIds : splits[i].pipeline = st.pipeline /\ splits[i].attempt = 0 =>
                                    splits[i].status # "pending"
         [] st.what = "done" -> query = "done"
         [] st.what = "failed" -> query = "failed"
         [] OTHER -> FALSE
    /\ UNCHANGED vars

\* The step's action, by its kind.
Act(st) ==
    CASE st.kind = "stop" -> StopStep(st)
      [] st.kind = "ready" -> ReadyStep(st)
      [] st.kind = "dispatch" -> DispatchStep(st)
      [] st.kind = "start" -> StartStep(st)
      [] st.kind = "run" -> RunStep(st)
      [] st.kind = "receive" -> ReceiveStep(st)
      [] st.kind = "check" -> CheckStep(st)
      [] OTHER -> FALSE

\* The last step of a record checks the partition owners the record shows.
Match ==
    /\ l <= Len(TheTraces[tr])
    /\ ~Step.diagnose
    /\ Act(Step)
    /\ IF "owners" \in DOMAIN Step THEN OwnerTriples(owners') = Step.owners ELSE TRUE
    /\ l' = l + 1
    /\ UNCHANGED tr
    \* last, so that it is printed only for a step taken
    /\ PrintT(<<"took", tr, l>>)

\* What the model had when it could not take a step, to read with the
\* step's record: the split's status and why it may be blocked, a worker's
\* queue, the events in the inbox.
Why ==
    LET st == Step
        split(i) == IF i \in SplitIds
                    THEN [split |-> i, status |-> splits[i].status, worker |-> splits[i].worker,
                          attempt |-> splits[i].attempt, blocked |-> Blocked(i)]
                    ELSE [split |-> i, status |-> "not made"]
    IN CASE st.kind = "dispatch" ->
              [split |-> split(st.split), up |-> cluster[st.worker],
               queued |-> Cardinality(QueuedOn(st.worker))]
         [] st.kind \in {"start", "run"} ->
              [queue |-> [j \in DOMAIN queue[st.worker] |->
                            LET e == queue[st.worker][j]
                            IN <<e.split, e.attempt, e.running>>],
               down |-> {w \in Workers : ~workerUp[w]},
               tables |-> cache[st.worker]]
         [] st.kind = "receive" ->
              [inbox |-> {<<e.type, e.worker, e.split, e.attempt>> : e \in inbox},
               split |-> split(st.split)]
         [] st.kind = "ready" -> [status |-> pipeStatus[st.pipeline], splits |-> Len(splits)]
         [] OTHER -> [query |-> query, pipelines |-> pipeStatus]

TraceInit ==
    /\ Init
    /\ tr \in DOMAIN Traces
    /\ l = 1

\* Every step taken: the trace is a behaviour of the model.
Accepted ==
    /\ l > Len(TheTraces[tr])
    /\ PrintT(<<"accepted", tr>>)
    /\ UNCHANGED <<vars, tr, l>>

\* When no action of the model can take step l, the trace's behaviour stops
\* there: it is rejected at the step after the last "took" TLC printed.
\* To say why, tools/tla.mjs checks the trace again, up to that step, with
\* the step marked diagnose: it is not taken, and what the model has then is
\* printed. (Asking TLC in the same run whether a step can be taken, with
\* ENABLED, would print it at once, but TLC evaluates ENABLED without the
\* shortcuts it takes for a step, and on a recovery through three
\* pipelines that took minutes.)
Diagnose ==
    /\ l <= Len(TheTraces[tr])
    /\ Step.diagnose
    /\ PrintT(<<"why", tr, l, Why>>)
    /\ UNCHANGED <<vars, tr, l>>

TraceNext == Match \/ Accepted \/ Diagnose

=============================================================================
