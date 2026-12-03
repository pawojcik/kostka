------------------------------ MODULE WholeOtherPartition ------------------------------
(***************************************************************************)
(* Broken rule: a split that reads a buffer whole per partition is given  *)
(* the outputs of every partition, not only its own: the join's split of  *)
(* partition 1 gets the build rows of partition 0 too.                    *)
(* Must break: WholeInputsComplete.                                        *)
(*                                                                         *)
(* On MCShuffleJoin, whose partition 1 has a probe file and no build      *)
(* file, so the extra outputs show. WholeOtherPartition.cfg replaces      *)
(* WholeKeys with WholeOtherPartitionWholeKeys, which differs from it in  *)
(* one line, marked.                                                       *)
(***************************************************************************)
EXTENDS MCShuffleJoin

WholeOtherPartitionWholeKeys(s) ==
    UNION {UNION {OutputsOf(wi.buffer, y) : y \in 0..(Bufs[wi.buffer].n - 1)}   \* was: OutputsOf(wi.buffer, WholePart(s, wi))
             : wi \in Pipes[s.pipeline].wholeInputs}

=============================================================================
