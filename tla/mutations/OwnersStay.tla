------------------------------ MODULE OwnersStay ------------------------------
(***************************************************************************)
(* Broken rule: a gone worker's partitions never move. HandleGone leaves  *)
(* the owners as they were, so a partition in use stays with a worker     *)
(* that is gone, and its splits can never run.                            *)
(* Must break: OneOwner.                                                   *)
(*                                                                         *)
(* OwnersStay.cfg replaces HandleGone with OwnersStayHandleGone, which    *)
(* differs from it in one line, marked.                                    *)
(***************************************************************************)
EXTENDS MCScan

OwnersStayHandleGone(w) ==
    LET up == UpWorkers \ {w}
        sp == [i \in SplitIds |-> IF splits[i].status = "queued" /\ splits[i].worker = w
                                  THEN [splits[i] EXCEPT !.status = "pending", !.worker = NoWorker]
                                  ELSE splits[i]]
        outs == [k \in DOMAIN outputs |-> IF outputs[k].worker = w /\ outputs[k].status = "available"
                                          THEN [outputs[k] EXCEPT !.status = "lost"]
                                          ELSE outputs[k]]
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
                  /\ UNCHANGED owners   \* was: w's partitions move to workers up
                  /\ UNCHANGED <<query, failure>>
       /\ UNCHANGED <<workerUp, stops, queue, store, cache, result>>

=============================================================================
