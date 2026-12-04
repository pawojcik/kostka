------------------------------ MODULE MCTwoStops ------------------------------
(***************************************************************************)
(* MCBroadcast's plan (a broadcast build of two files read whole by every *)
(* probe split, a gather, the result pipeline) on 3 workers on 3 nodes,   *)
(* and two of the nodes may stop: a second stop may come while the first  *)
(* one's recovery runs, and lose the outputs that recovery made again.    *)
(* Every property, Terminates too. In the full tier: 182,858 distinct     *)
(* states with the invariants only, too many for a Raspberry Pi to check  *)
(* Terminates on.                                                          *)
(***************************************************************************)
EXTENDS MCBroadcast

MCWorkers3 == {0, 1, 2}

=============================================================================
