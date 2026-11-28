# NNNN: Title

- **Status:** Accepted (YYYY-MM-DD) | Superseded by NNNN
- **Project:** `work/<name>/spec.md`
- **Affects:** the paths it concerns, e.g. `src/execution/coordinator/`, `src/ui/app/program.tsx`

## Context

What was true before, and why it was a problem or a limit. Enough for someone who has
not seen the project.

## Decision

What was decided and built: the concept, the boundary, the protocol, or the change to
how the engine works.

## Design

The concepts, the flow, and the interfaces as they are now in the code, with Mermaid
diagrams. Where it sits in the onion (domain or infrastructure), and the public
interface of each module it touches.

```mermaid
sequenceDiagram
  participant C as Coordinator
  participant W as Worker
  C->>W: Command
  W-->>C: Event
```

## Consequences

What this makes possible, what it costs, and what it rules out. What stays as it was.

## Alternatives considered

- **Alternative:** what it is, and why not.
