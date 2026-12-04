------------------------------ MODULE StartTooMany ------------------------------
(***************************************************************************)
(* Broken rule: a worker starts a split while every core runs one: Start  *)
(* checks the running splits against Cores + 1, so a 2-core worker runs a *)
(* third split.                                                            *)
(* Must break: CoresBounded.                                               *)
(*                                                                         *)
(* On MCScan's plan with 2 cores per worker and QueueDepth 4, so that one *)
(* worker may get all 3 files. StartTooMany.cfg replaces Start with       *)
(* StartTooManyStart below, which differs from it in one line, marked.    *)
(***************************************************************************)
EXTENDS MCScan

StartTooManyStart(w) ==
    /\ Idle
    /\ workerUp[w]
    /\ Cardinality(RunningOn(w)) < Cores + 1   \* was: < Cores
    /\ \E j \in DOMAIN queue[w] : ~queue[w][j].running
    /\ LET j == CHOOSE j \in DOMAIN queue[w] :
                  ~queue[w][j].running /\ \A i \in 1..(j - 1) : queue[w][i].running
       IN queue' = [queue EXCEPT ![w][j].running = TRUE]
    /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, splits, outputs,
                   bufStatus, owners, store, cache, inbox, result, query, failure>>

=============================================================================
