------------------------------ MODULE MCLimit ------------------------------
(***************************************************************************)
(* A Limit, as in `SELECT * FROM t LIMIT 2`: a scan of 3 files (P0)       *)
(* writes to a Limit's gather (B0) with Enough 2, and the result pipeline *)
(* (P1, the final Limit) reads it whole. Once B0 holds 2 tokens, P0's     *)
(* pending splits never sent are skipped. 2 workers on 2 nodes, and one   *)
(* node may stop: before the skip, or after it, losing tokens B0 counted; *)
(* a split Recover puts back then still runs.                             *)
(***************************************************************************)
EXTENDS KostkaProtocol

MCWorkers == {0, 1}
MCNodeOf == (0 :> 0) @@ (1 :> 1)

MCPipes ==
    (0 :> [dependsOn |-> {},
           source |-> [files |-> <<"f1", "f2", "f3">>, buffer |-> NoBuffer, whole |-> FALSE, always |-> {}],
           wholeInputs |-> {}, sink |-> 0, filtered |-> FALSE])
 @@ (1 :> [dependsOn |-> {0},
           source |-> [files |-> <<>>, buffer |-> 0, whole |-> TRUE, always |-> {0}],
           wholeInputs |-> {}, sink |-> NoBuffer, filtered |-> FALSE])

MCBufs ==
    (0 :> [mode |-> "gather", n |-> 1, partitioning |-> 0, producer |-> 0,
           consumers |-> {1}, enough |-> 2])

\* A gather has one partition: every token goes to it.
MCPart == [t \in {"f1", "f2", "f3"} |-> 0]

=============================================================================
