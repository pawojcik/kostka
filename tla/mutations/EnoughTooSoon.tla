------------------------------ MODULE EnoughTooSoon ------------------------------
(***************************************************************************)
(* Broken rule: a Limit's gather skips its producer's pending splits      *)
(* before it holds Enough tokens: it counts one token too many.           *)
(* Must break: EnoughRows.                                                 *)
(*                                                                         *)
(* On MCLimitLive (MCLimit's plan with no stop), so that MCLimit's known  *)
(* bug (KNOWN.md), which needs a stop, cannot hide it.                    *)
(* EnoughTooSoon.cfg replaces SkipForEnough with                          *)
(* EnoughTooSoonSkipForEnough, which differs from it in one line, marked. *)
(***************************************************************************)
EXTENDS MCLimitLive

EnoughTooSoonSkipForEnough(p, sp, outs) ==
    LET b == Pipes[p].sink
        held == SumTokens(outs, {k \in DOMAIN outs : outs[k].buffer = b /\ outs[k].status = "available"})
    IN IF b # NoBuffer /\ Bufs[b].enough # NoLimit /\ held + 1 >= Bufs[b].enough   \* was: held >= ...
       THEN [j \in DOMAIN sp |-> IF sp[j].pipeline = p /\ sp[j].status = "pending"
                                 THEN [sp[j] EXCEPT !.status = "skipped"] ELSE sp[j]]
       ELSE sp

=============================================================================
