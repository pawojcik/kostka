# Title

- **Status:** Draft | Ready | In progress | Done (YYYY-MM-DD)
- **Affects:** the paths it concerns, e.g. `src/engines/kostka/coordinator/`, `src/ui/app/query.tsx`

## Context

What is true today, and why it is a problem or a limit. Enough for someone who has not
seen the discussion.

## Goals

1. **G1:** what will be true afterwards, observable from outside the module.

## Non-goals

What this deliberately leaves out, and what stays as it is.

## Design

The concepts, the flow, and the interfaces that change, and why. Where it sits in the
onion (domain or infrastructure), and the public interface of each module it touches.

```mermaid
sequenceDiagram
  participant C as Coordinator
  participant W as Worker
  C->>W: Command
  W-->>C: Event
```

### Failures and limits

What happens when a worker is gone, memory runs short, or input is empty.

### Compatibility

What changes for existing behaviour, settings, stored data, tests and tutorials. Is
it behind a setting, and what is the default?

### Workbench and docs

What the workbench shows of it, and what changes in `README.md` and the tutorials.

## Exit criteria

1. (G1) One falsifiable sentence, under stated conditions. Checked by: a test, or a run.

## Alternatives considered

- **Alternative:** what it is, and why not.

## Unreachable goals

Filled in by the orchestrator: a goal that turned out not to be reachable, why, and
what was delivered instead. None.

## Changes during execution

Filled in by the orchestrator: ad hoc tasks, dropped tasks, and departures from the
design, each with its reason. None.
