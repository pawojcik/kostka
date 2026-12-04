---------------------------- MODULE QueuePerPipeline ----------------------------
(***************************************************************************)
(* Broken rule: the coordinator counts a worker's splits per pipeline, as  *)
(* the code does today, so a worker can hold QueueDepth splits of each     *)
(* pipeline that runs: Dispatch checks room against the splits of the      *)
(* split's own pipeline, not of all pipelines together.                    *)
(* Must break: QueuesBounded.                                              *)
(*                                                                         *)
(* QueuePerPipeline.cfg replaces Dispatch with QueuePerPipelineDispatch    *)
(* below, which differs from it in one line, marked. It runs on            *)
(* MCShuffleJoin, whose two scans run at the same time: on MCScan, P1      *)
(* waits for P0, so the two counts never differ.                           *)
(***************************************************************************)
EXTENDS MCShuffleJoin

\* The marked line was: Cardinality(QueuedOn(w)) < QueueDepth
QueuePerPipelineDispatch(i, w) ==
    LET p == splits[i].pipeline
    IN /\ Idle
       /\ cluster[w] = "up"
       /\ pipeStatus[p] = "running"
       /\ MayGet(i, w)
       /\ Cardinality(QueuedOf(p, w)) < QueueDepth   \* the broken line
       /\ SendSplit(i, w)
       /\ UNCHANGED <<workerUp, cluster, stops, pipeStatus, outputs, bufStatus,
                      owners, store, cache, inbox, result, query, failure>>

=============================================================================
