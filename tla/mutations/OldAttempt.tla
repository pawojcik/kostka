------------------------------ MODULE OldAttempt ------------------------------
(***************************************************************************)
(* Broken rule: the coordinator takes a SplitDone from an old attempt.    *)
(* Receive no longer asks that the event is from the split's current      *)
(* attempt on a worker up (Current, and cluster[e.worker] = "up").        *)
(* Must break: NoDuplicateResult.                                          *)
(*                                                                         *)
(* An old attempt's event exists only when a stopped node's events are    *)
(* delivered late: the model, as sim.ts, loses them with the node, and no *)
(* other step sends a split again while its event is on its way. So     *)
(* StopNode changes too: it keeps those events in the inbox, as a real   *)
(* network may. With only that change, the model is right (the checks    *)
(* above drop the late events); with only the Receive change, no old     *)
(* event ever comes. The two changed lines are marked.                    *)
(*                                                                         *)
(* Receive loses two guards, as the code has two: Coordinator.on drops an  *)
(* event from a worker that is gone, and splitDone drops one that is not   *)
(* from the split's current attempt on that worker (Current). Each alone   *)
(* drops a stopped node's late event: its worker is gone, and the split    *)
(* it ran went back to pending (and maybe out again), so its attempt is    *)
(* not current. With one guard left, nothing would break.                  *)
(***************************************************************************)
EXTENDS MCScan

OldAttemptStopNode(n) ==
    /\ Idle
    /\ stops < MaxStops
    /\ workerUp[n]
    /\ stops' = stops + 1
    /\ workerUp' = [workerUp EXCEPT ![n] = FALSE]
    /\ \E got \in SUBSET Prefetchable(n) :
         LET copies(v, j) == {t[3] : t \in {u \in got : u[1] = v /\ u[2] = j}}
         IN queue' = [v \in Workers |->
                        IF v = n THEN <<>>
                        ELSE [j \in DOMAIN queue[v] |->
                                [queue[v][j] EXCEPT !.fetched = @ \cup copies(v, j)]]]
    /\ store' = [store EXCEPT ![n] = {}]
    /\ cache' = [cache EXCEPT ![n] = {}]
    /\ inbox' = inbox \cup {WorkerGone(n)}   \* was: {e \in inbox : e.worker # n} \cup ...
    /\ UNCHANGED <<cluster, pipeStatus, splits, outputs, bufStatus, owners,
                   result, query, failure>>

OldAttemptReceive(e) ==
    /\ query = "running"
    /\ e \in inbox
    /\ IF UrgentPending THEN Urgent(e) ELSE ~ReadyPending
    /\ inbox' = inbox \ {e}
    /\ CASE e.type = "WorkerGone" /\ cluster[e.worker] = "up" -> HandleGone(e.worker)
         [] e.type = "SplitDone" -> AcceptDone(e)   \* was: /\ cluster[e.worker] = "up" /\ Current(e)
         [] e.type = "SplitFailed" /\ cluster[e.worker] = "up" /\ Current(e) -> AcceptFailed(e)
         [] OTHER -> UNCHANGED <<workerUp, cluster, stops, pipeStatus, splits, outputs,
                                 bufStatus, owners, queue, store, cache, result, query, failure>>

=============================================================================
