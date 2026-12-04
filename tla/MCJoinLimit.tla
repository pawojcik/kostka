------------------------------ MODULE MCJoinLimit ------------------------------
(***************************************************************************)
(* A shuffle join and a Limit in one plan, as in                           *)
(* `SELECT * FROM (SELECT * FROM a LIMIT 1) x JOIN b ON x.k = b.k` with    *)
(* the join strategy shuffle. The scan of a (P0, two files) writes to the  *)
(* Limit's gather (B0) with Enough 1; the Limit (P1) reads B0 whole and    *)
(* shuffles what it keeps into B1. The build scan (P2) shuffles b's file  *)
(* into B2, with the same partitioning as B1. The join (P3, the result    *)
(* pipeline) reads B1 as a stream and B2 whole, per partition. 2 workers  *)
(* on 2 nodes, and one node may stop: the join may run again after the    *)
(* Limit skipped a split, and the scans run again under it. Every         *)
(* property, Terminates too. In the full tier: too large for a Raspberry  *)
(* Pi.                                                                     *)
(***************************************************************************)
EXTENDS KostkaProtocol

MCWorkers == {0, 1}

Scan(files, sink) ==
    [dependsOn |-> {},
     source |-> [files |-> files, buffer |-> NoBuffer, whole |-> FALSE, always |-> {}],
     wholeInputs |-> {}, sink |-> sink, filtered |-> FALSE]

MCPipes ==
    (0 :> Scan(<<"a1", "a2">>, 0))
 @@ (1 :> [dependsOn |-> {0},
           source |-> [files |-> <<>>, buffer |-> 0, whole |-> TRUE, always |-> {0}],
           wholeInputs |-> {}, sink |-> 1, filtered |-> FALSE])
 @@ (2 :> Scan(<<"b1">>, 2))
 @@ (3 :> [dependsOn |-> {1, 2},
           source |-> [files |-> <<>>, buffer |-> 1, whole |-> FALSE, always |-> {}],
           wholeInputs |-> {[buffer |-> 2, per |-> "partition"]}, sink |-> NoBuffer, filtered |-> FALSE])

MCBufs ==
    (0 :> [mode |-> "gather", n |-> 1, partitioning |-> 0, producer |-> 0,
           consumers |-> {1}, enough |-> 1])
 @@ (1 :> [mode |-> "shuffle", n |-> 2, partitioning |-> 1, producer |-> 1,
           consumers |-> {3}, enough |-> NoLimit])
 @@ (2 :> [mode |-> "shuffle", n |-> 2, partitioning |-> 1, producer |-> 2,
           consumers |-> {3}, enough |-> NoLimit])

\* a1 and b1 meet in partition 0; a2 goes to partition 1, where the build
\* side is empty.
MCPart == ("a1" :> 0) @@ ("a2" :> 1) @@ ("b1" :> 0)

=============================================================================
