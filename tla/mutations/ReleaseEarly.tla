------------------------------ MODULE ReleaseEarly ------------------------------
(***************************************************************************)
(* Broken rule: a buffer is released while its readers still need it.    *)
(* When a pipeline is done, every sealed buffer that has readers is       *)
(* released, whether they are done or not.                                *)
(* Must break: ReleasedNotNeeded.                                          *)
(*                                                                         *)
(* ReleaseEarly.cfg replaces ToRelease with ReleaseEarlyToRelease, which  *)
(* differs from it in one line, marked.                                    *)
(***************************************************************************)
EXTENDS MCScan

ReleaseEarlyToRelease(ps, bs) ==
    {b \in Buffers : /\ bs[b] = "sealed"
                     /\ Bufs[b].consumers # {}}
                     \* was also: /\ \A c \in Bufs[b].consumers : ps[c] = "done"

=============================================================================
