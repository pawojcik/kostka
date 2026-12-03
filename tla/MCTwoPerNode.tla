------------------------------ MODULE MCTwoPerNode ------------------------------
(***************************************************************************)
(* MCShuffleJoin's plan with 2 workers on each of 2 nodes: w0 and w1 on   *)
(* node 0, w2 and w3 on node 1. Worker and node ids differ, and one node   *)
(* stopping makes two workers gone at once (two WorkerGone events). The    *)
(* probe side has one file (a1), so the join has one split: with twice the *)
(* workers, a second probe file makes too many states to check in a few    *)
(* minutes on a Raspberry Pi.                                              *)
(*                                                                         *)
(* The workers are model values, not numbers, so that TLC can use their    *)
(* symmetry: nothing in the protocol tells two workers apart but the node  *)
(* they are on, so a state and the same state with the workers swapped in  *)
(* a way that keeps who shares a node (w0 with w1, or the two nodes'       *)
(* pairs with each other) are checked once. That divides the states by up  *)
(* to 8. Symmetry is not sound for liveness, so this instance checks the   *)
(* safety properties only.                                                 *)
(***************************************************************************)
EXTENDS MCShuffleJoin

CONSTANTS w0, w1, w2, w3

MCWorkers4 == {w0, w1, w2, w3}
MCNodeOf4 == (w0 :> 0) @@ (w1 :> 0) @@ (w2 :> 1) @@ (w3 :> 1)

\* MCShuffleJoin's plan with one probe file, a1, so that the join has one
\* split.
MCPipes1 == [MCPipes EXCEPT ![1] = Scan(<<"a1">>, 1)]

\* The permutations of the workers that keep who shares a node.
MCSymmetry == {f \in Permutations(MCWorkers4) :
                 \A w, v \in MCWorkers4 : MCNodeOf4[w] = MCNodeOf4[v] <=> MCNodeOf4[f[w]] = MCNodeOf4[f[v]]}

=============================================================================
