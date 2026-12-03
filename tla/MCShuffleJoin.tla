------------------------------ MODULE MCShuffleJoin ------------------------------
(***************************************************************************)
(* A shuffle join, as in `SELECT count(1) FROM a JOIN b ON a.k = b.k`     *)
(* with the join strategy shuffle: the build scan (P0) shuffles b's file   *)
(* into B0 and the probe scan (P1) shuffles a's two files into B1, both    *)
(* into 2 partitions that share a partitioning, so that partition y of     *)
(* both meets on its owner. The join (P2) reads B1 as a stream and B0      *)
(* whole, per partition, and writes its partial counts to a gather (B2),   *)
(* which the result pipeline (P3, the final count) reads whole. 2 workers  *)
(* on 2 nodes, and one node may stop.                                      *)
(*                                                                         *)
(* One build file, not two: a fourth file makes about seven times the     *)
(* states, too many to check in a few minutes on a Raspberry Pi.          *)
(***************************************************************************)
EXTENDS KostkaProtocol

MCWorkers == {0, 1}
MCNodeOf == (0 :> 0) @@ (1 :> 1)

Scan(files, sink) ==
    [dependsOn |-> {},
     source |-> [files |-> files, buffer |-> NoBuffer, whole |-> FALSE, always |-> {}],
     wholeInputs |-> {}, sink |-> sink, filtered |-> FALSE]

MCPipes ==
    (0 :> Scan(<<"b1">>, 0))
 @@ (1 :> Scan(<<"a1", "a2">>, 1))
 @@ (2 :> [dependsOn |-> {0, 1},
           source |-> [files |-> <<>>, buffer |-> 1, whole |-> FALSE, always |-> {}],
           wholeInputs |-> {[buffer |-> 0, per |-> "partition"]}, sink |-> 2, filtered |-> FALSE])
 @@ (3 :> [dependsOn |-> {2},
           source |-> [files |-> <<>>, buffer |-> 2, whole |-> TRUE, always |-> {0}],
           wholeInputs |-> {}, sink |-> NoBuffer, filtered |-> FALSE])

MCBufs ==
    (0 :> [mode |-> "shuffle", n |-> 2, partitioning |-> 0, producer |-> 0,
           consumers |-> {2}, enough |-> NoLimit])
 @@ (1 :> [mode |-> "shuffle", n |-> 2, partitioning |-> 0, producer |-> 1,
           consumers |-> {2}, enough |-> NoLimit])
 @@ (2 :> [mode |-> "gather", n |-> 1, partitioning |-> 2, producer |-> 2,
           consumers |-> {3}, enough |-> NoLimit])

\* Each file's rows hash to one partition: b1 and a1 meet in partition 0; a2
\* goes to partition 1, where the build side is empty.
MCPart == ("b1" :> 0) @@ ("a1" :> 0) @@ ("a2" :> 1)

=============================================================================
