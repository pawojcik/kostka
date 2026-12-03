------------------------------ MODULE MCShuffleJoinLive ------------------------------
(***************************************************************************)
(* MCShuffleJoin's plan with two build files and one probe file, all in   *)
(* partition 0: small enough for TLC to check Terminates, a liveness      *)
(* property, on a shuffle join with partition owners and Move in a few    *)
(* minutes. The join's split reads two outputs of B0 whole, so a split    *)
(* that was sent only part of its build side (one output lost, the other  *)
(* still there) breaks WholeInputsComplete.                               *)
(***************************************************************************)
EXTENDS MCShuffleJoin

MCPipesLive == [MCPipes EXCEPT ![0] = Scan(<<"b1", "b2">>, 0), ![1] = Scan(<<"a1">>, 1)]
MCPartLive == ("b1" :> 0) @@ ("b2" :> 0) @@ ("a1" :> 0)

=============================================================================
