------------------------------ MODULE DispatchBlocked ------------------------------
(***************************************************************************)
(* Broken rule: a blocked split is dispatched. The coordinator never sees *)
(* a split as blocked, so a split that reads a lost output (its node      *)
(* stopped, and the split that made it runs again) is sent anyway.        *)
(* Must break: ReadsAvailable.                                             *)
(*                                                                         *)
(* DispatchBlocked.cfg replaces Blocked with DispatchBlockedBlocked.      *)
(***************************************************************************)
EXTENDS MCScan

DispatchBlockedBlocked(i) == FALSE   \* was: an output it reads is not available, ...

=============================================================================
