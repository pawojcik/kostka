------------------------------ MODULE MCShuffleJoinCores ------------------------------
(***************************************************************************)
(* MCShuffleJoin's plan, with both probe files, on 2 workers of 2 cores    *)
(* each, with QueueDepth 4 (2 * Cores): splits of the build and probe      *)
(* scans run side by side on one worker, the join's two partitions may    *)
(* run at once on one worker, and two splits of a worker end in either    *)
(* order. Every property, Terminates too. In the full tier: too large for *)
(* a Raspberry Pi.                                                          *)
(***************************************************************************)
EXTENDS MCShuffleJoin

=============================================================================
