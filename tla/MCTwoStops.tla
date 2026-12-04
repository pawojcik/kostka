------------------------------ MODULE MCTwoStops ------------------------------
(***************************************************************************)
(* MCShuffleJoinLive's plan (two build files and one probe file, all in    *)
(* partition 0) on 3 workers on 3 nodes, and two of the nodes may stop:   *)
(* a second stop may come while the first one's recovery runs, and lose   *)
(* the outputs that recovery made again. Every property, Terminates too.  *)
(* In the full tier: too large for a Raspberry Pi.                         *)
(***************************************************************************)
EXTENDS MCShuffleJoinLive

MCWorkers3 == {0, 1, 2}

=============================================================================
