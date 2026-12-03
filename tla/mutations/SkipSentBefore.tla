------------------------------ MODULE SkipSentBefore ------------------------------
(***************************************************************************)
(* Broken rule: a Limit's gather that holds Enough tokens skips every     *)
(* pending split of its producer, also one sent before, which Recover    *)
(* put back to make a lost output a reader still needs. A skipped split  *)
(* is never run again, so the output is never made: the bug that         *)
(* KNOWN.md recorded before it was fixed.                                 *)
(* Must break: ReleasedNotNeeded.                                          *)
(*                                                                         *)
(* SkipSentBefore.cfg replaces SkipForEnough with                         *)
(* SkipSentBeforeSkipForEnough, which differs from it in one line, marked.*)
(***************************************************************************)
EXTENDS MCLimit

SkipSentBeforeSkipForEnough(p, sp, outs) ==
    LET b == Pipes[p].sink
        held == SumTokens(outs, {k \in DOMAIN outs : outs[k].buffer = b /\ outs[k].status = "available"})
    IN IF b # NoBuffer /\ Bufs[b].enough # NoLimit /\ held >= Bufs[b].enough
       THEN [j \in DOMAIN sp |-> IF sp[j].pipeline = p /\ sp[j].status = "pending"   \* was: ... /\ sp[j].attempt = 0
                                 THEN [sp[j] EXCEPT !.status = "skipped"] ELSE sp[j]]
       ELSE sp

=============================================================================
