------------------------------ MODULE MCLimitSafety ------------------------------
(***************************************************************************)
(* MCLimit's plan, checked for every safety property but the one its      *)
(* known bug breaks (ReleasedNotNeeded, in KNOWN.md). TLC stops at the    *)
(* first violation, so MCLimit itself explores only the states before    *)
(* the bug; this configuration explores all of them, those after a skip  *)
(* and a node stop too, and checks EnoughRows there.                      *)
(***************************************************************************)
EXTENDS MCLimit

=============================================================================
