------------------------------ MODULE QueueTooDeep ------------------------------
(***************************************************************************)
(* Broken rule: a worker gets a split while it already holds QueueDepth   *)
(* splits, of all pipelines together: Dispatch checks room against        *)
(* QueueDepth + 1.                                                         *)
(* Must break: QueuesBounded.                                              *)
(*                                                                         *)
(* QueueTooDeep.cfg replaces Dispatch with QueueTooDeepDispatch below,    *)
(* which differs from it in one line, marked.                             *)
(***************************************************************************)
EXTENDS MCScan

QueueTooDeepDispatch(i, w) ==
    LET p == splits[i].pipeline
    IN /\ Idle
       /\ cluster[w] = "up"
       /\ pipeStatus[p] = "running"
       /\ MayGet(i, w)
       /\ Cardinality(QueuedOn(w)) < QueueDepth + 1   \* was: < QueueDepth
       /\ SendSplit(i, w)
       /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, outputs, bufStatus,
                      owners, store, cache, inbox, result, query, failure>>

=============================================================================
