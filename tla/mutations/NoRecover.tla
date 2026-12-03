------------------------------ MODULE NoRecover ------------------------------
(***************************************************************************)
(* Broken rule: Recover is skipped. When a worker is gone, the splits     *)
(* that made its outputs are not run again, so a split that reads a lost  *)
(* output waits for it forever and the query never ends.                  *)
(* Must break: Terminates.                                                 *)
(*                                                                         *)
(* NoRecover.cfg replaces Recover with NoRecoverRecover, which changes   *)
(* nothing. It leaves out ReleasedNotNeeded, which this bug breaks first  *)
(* (an output lost and needed whose split is done), and the deadlock     *)
(* check, which TLC would report first (the stuck query has no step).    *)
(***************************************************************************)
EXTENDS MCScan

NoRecoverRecover(outs, sp, ps, bs) == [splits |-> sp, pipes |-> ps, bufs |-> bs]   \* was: run again, to a fixpoint

=============================================================================
