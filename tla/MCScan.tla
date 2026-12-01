------------------------------ MODULE MCScan ------------------------------
(***************************************************************************)
(* The smallest instance: a scan of 3 files into a gather (P0), then the  *)
(* result pipeline reading the gather (P1). 2 workers on 2 nodes, and one *)
(* node may stop. As in `SELECT * FROM t` with a gather before the result. *)
(***************************************************************************)
EXTENDS KostkaProtocol

MCWorkers == {0, 1}
MCNodeOf == (0 :> 0) @@ (1 :> 1)

MCPipes ==
    (0 :> [dependsOn |-> {},
           source |-> [files |-> <<"f1", "f2", "f3">>, buffer |-> NoBuffer, whole |-> FALSE, always |-> {}],
           wholeInputs |-> {}, sink |-> 0, filtered |-> FALSE])
 @@ (1 :> [dependsOn |-> {0},
           source |-> [files |-> <<>>, buffer |-> 0, whole |-> FALSE, always |-> {}],
           wholeInputs |-> {}, sink |-> NoBuffer, filtered |-> FALSE])

MCBufs ==
    (0 :> [mode |-> "gather", n |-> 1, partitioning |-> 0, producer |-> 0,
           consumers |-> {1}, enough |-> NoLimit])

\* A gather has one partition: every token goes to it.
MCPart == [t \in {"f1", "f2", "f3"} |-> 0]

=============================================================================
