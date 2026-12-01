------------------------------ MODULE MCScanErrors ------------------------------
(***************************************************************************)
(* MCScan's plan, where any split may fail with an error (out of memory)  *)
(* and no node stops: the query must then end failed, never stuck. Errors *)
(* and stops are checked apart, since an error that may come at any step  *)
(* multiplies the states of the stops by three.                           *)
(***************************************************************************)
EXTENDS MCScan

=============================================================================
