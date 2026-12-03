---- MODULE MCMeasureSafety ----
\* Temporary: larger instances, to measure TLC on a GitHub runner.
EXTENDS MCShuffleJoin

\* a fourth file: b2, in partition 1
MCPipes4 == [MCPipes EXCEPT ![0] = Scan(<<"b1", "b2">>, 0)]
MCPart4 == MCPart @@ ("b2" :> 1)

\* 3 workers on 3 nodes
MCWorkers3 == {0, 1, 2}
MCNodeOf3 == (0 :> 0) @@ (1 :> 1) @@ (2 :> 2)
====
