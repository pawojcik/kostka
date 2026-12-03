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
    LET gone == {w \in Workers : NodeOf[w] = n}
    IN /\ Idle
       /\ stops < MaxStops
       /\ \E w \in gone : workerUp[w]
       /\ stops' = stops + 1
       /\ workerUp' = [w \in Workers |-> IF w \in gone THEN FALSE ELSE workerUp[w]]
       /\ queue' = [w \in Workers |-> IF w \in gone THEN [p \in Pipelines |-> <<>>] ELSE queue[w]]
       /\ store' = [w \in Workers |-> IF w \in gone THEN {} ELSE store[w]]
       /\ cache' = [w \in Workers |-> IF w \in gone THEN {} ELSE cache[w]]
       /\ inbox' = inbox \cup {WorkerGone(w) : w \in gone}   \* was: {e \in inbox : e.worker \notin gone} \cup ...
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
