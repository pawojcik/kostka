---- MODULE MCMeasureLive ----
\* Temporary: larger instances, to measure TLC with a liveness property on a GitHub runner.
EXTENDS MCScan

\* 3 workers on 3 nodes
MCWorkers3 == {0, 1, 2}
MCNodeOf3 == (0 :> 0) @@ (1 :> 1) @@ (2 :> 2)
====
