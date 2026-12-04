------------------------------ MODULE MCTwoCores ------------------------------
(***************************************************************************)
(* MCShuffleJoin's plan with one probe file, on 2 workers of 2 cores each, *)
(* with QueueDepth 4 (2 * Cores): a worker runs two splits at once (the    *)
(* build and the probe scan's, or the join's and a scan's run again), and *)
(* they end in either order. The probe side has one file (a1), so the     *)
(* join has one split: small enough for every property, Terminates too,   *)
(* on a Raspberry Pi. MCShuffleJoinCores, in the full tier, has both      *)
(* probe files.                                                            *)
(***************************************************************************)
EXTENDS MCShuffleJoin

\* MCShuffleJoin's plan with one probe file, a1, so that the join has one
\* split.
MCPipes1 == [MCPipes EXCEPT ![1] = Scan(<<"a1">>, 1)]

=============================================================================
