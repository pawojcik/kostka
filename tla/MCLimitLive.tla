------------------------------ MODULE MCLimitLive ------------------------------
(***************************************************************************)
(* MCLimit's plan with no node stop: the known bug (KNOWN.md) needs one,  *)
(* so here every property holds and TLC checks Terminates, and the        *)
(* deadlock check, on a Limit whose gather skips its producer's splits.  *)
(***************************************************************************)
EXTENDS MCLimit

=============================================================================
