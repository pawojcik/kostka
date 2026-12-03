------------------------------ MODULE DoneTooSoon ------------------------------
(***************************************************************************)
(* Broken rule: a pipeline is done while a split of it still runs. When   *)
(* a SplitDone comes and no split of the pipeline is pending, the         *)
(* pipeline is done, though a queued one has not reported yet; its reader *)
(* starts without that split's tokens, and the result misses them.        *)
(* Must break: ExactlyOnce.                                                *)
(*                                                                         *)
(* DoneTooSoon.cfg replaces AcceptDone with DoneTooSoonAcceptDone, which  *)
(* differs from it in one line, marked.                                    *)
(***************************************************************************)
EXTENDS MCScan

DoneTooSoonAcceptDone(e) ==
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
       \* was: ... => sp[j].status \in {"done", "skipped"}
       /\ IF pipeStatus[p] = "running" /\ \A j \in SplitIds : sp[j].pipeline = p => sp[j].status \in {"done", "skipped", "queued"}
          THEN Complete(p, pipeStatus, bs, outs)
          ELSE /\ outputs' = outs
               /\ bufStatus' = bs
               /\ UNCHANGED <<pipeStatus, store, cache, query>>
       /\ UNCHANGED <<workerUp, cluster, stops, owners, queue, failure>>

=============================================================================
