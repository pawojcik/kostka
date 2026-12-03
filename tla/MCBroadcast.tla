------------------------------ MODULE MCBroadcast ------------------------------
(***************************************************************************)
(* A broadcast join, as in `SELECT count(1) FROM a JOIN b ON a.k = b.k`   *)
(* with a small b: the build scan (P0) writes b to a broadcast buffer     *)
(* (B0), and every split of the probe scan (P1) reads all of B0 whole, so *)
(* P1 waits for P0. P1 writes its partial counts to a gather (B1), which  *)
(* the result pipeline (P2, the final count) reads whole. 2 workers on 2  *)
(* nodes, and one node may stop. b has two files, so B0 has two outputs: *)
(* a probe split sent only one of them breaks WholeInputsComplete.        *)
(*                                                                         *)
(* The probe scan has a runtime filter (the keys of b): it may rule out    *)
(* a's file, so P1 may be ready with no split, done at once, and the      *)
(* result pipeline reads an empty B1.                                     *)
(***************************************************************************)
EXTENDS KostkaProtocol

MCWorkers == {0, 1}
MCNodeOf == (0 :> 0) @@ (1 :> 1)

MCPipes ==
    (0 :> [dependsOn |-> {},
           source |-> [files |-> <<"b1", "b2">>, buffer |-> NoBuffer, whole |-> FALSE, always |-> {}],
           wholeInputs |-> {}, sink |-> 0, filtered |-> FALSE])
 @@ (1 :> [dependsOn |-> {0},
           source |-> [files |-> <<"a1">>, buffer |-> NoBuffer, whole |-> FALSE, always |-> {}],
           wholeInputs |-> {[buffer |-> 0, per |-> "all"]}, sink |-> 1, filtered |-> TRUE])
 @@ (2 :> [dependsOn |-> {1},
           source |-> [files |-> <<>>, buffer |-> 1, whole |-> TRUE, always |-> {0}],
           wholeInputs |-> {}, sink |-> NoBuffer, filtered |-> FALSE])

MCBufs ==
    (0 :> [mode |-> "broadcast", n |-> 1, partitioning |-> 0, producer |-> 0,
           consumers |-> {1}, enough |-> NoLimit])
 @@ (1 :> [mode |-> "gather", n |-> 1, partitioning |-> 1, producer |-> 1,
           consumers |-> {2}, enough |-> NoLimit])

\* A broadcast and a gather have one partition: every token goes to it.
MCPart == [t \in {"b1", "b2", "a1"} |-> 0]

=============================================================================
