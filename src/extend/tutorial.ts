// A tutorial: data in the repository that walks a reader through writing an extension,
// step by step. Each tutorial is a folder under tutorials/: `tutorial.ts` (its steps,
// as a `Tutorial`), `starter.ts` (the code the reader starts from), one reference
// solution per step (`solution-1.ts`, …, and `solution.ts` for the last step) and
// `checks.ts`. The starter and the solutions are source text for the loader, not
// modules the build imports: a Tutorial names them, and whoever shows or checks the
// code reads them (a test from disk; the workbench from the copies `npm run build`
// puts in docs/tutorials/).
//
// The reader's code is one file that carries over from step to step. A step may add
// starter code of its own (a stub of a function the step is about): it goes where the
// code has that step's marker, a line `// @step <n>`, and replaces the marker. If the
// reader deleted the marker, it goes at the end. Either way it never replaces the
// reader's code.

import type { Check, CheckTable } from "./checks.ts";

/** One step of a tutorial. */
export interface Step {
  readonly title: string;
  /** What to do: paragraphs (blank lines between them), "- " lists, "## " headings,
   * blocks of code between "```" lines, and `inline code` (ui/app/instructions.ts
   * says the format). */
  readonly instructions: string;
  /** The members of the extension API the step uses, by their `kostka.docs` name. */
  readonly api: readonly string[];
  /** Code this step adds at its marker (`stepMarker`), or null. */
  readonly starter: string | null;
  /** The file of the reference solution as it is after this step. */
  readonly solution: string;
  /** This step's own checks. Running a step's checks runs every earlier step's too. */
  readonly checks: readonly Check[];
  /** A query that uses what the step built, which "Try it in a query" opens. It runs
   * over the NYC taxi tables (`loaders/taxi/`) and the tutorial's example tables,
   * which the Learn tab creates first when they are missing. */
  readonly example: string;
}

export interface Tutorial {
  /** Its folder under tutorials/, and the extension's name when its code is checked. */
  readonly id: string;
  readonly title: string;
  /** One sentence on what the reader builds. */
  readonly summary: string;
  /** The file the reader starts from, before step 1. */
  readonly starter: string;
  /** The tables a check's Database (and its reference SQLite) has. */
  readonly tables: readonly CheckTable[];
  /** Tables the steps' examples query besides the NYC taxi tables: "Try it in a
   * query" creates each one that is missing in the engine's Database. */
  readonly exampleTables: readonly CheckTable[];
  readonly steps: readonly Step[];
}

/** The line that marks where step `step`'s starter code goes. */
export function stepMarker(step: number): string {
  return `// @step ${step}`;
}

/** `code` with step `step`'s starter code added: in place of the step's marker line
 * (ignoring the line's indentation), or at the end when the marker is gone. A step
 * with no starter leaves the code as it is. */
export function addStepStarter(tutorial: Tutorial, step: number, code: string): string {
  const starter = stepOf(tutorial, step).starter;
  if (starter === null) return code;
  const lines = code.split("\n");
  const at = lines.findIndex((l) => l.trim() === stepMarker(step));
  if (at < 0) return `${code.trimEnd()}\n\n${starter.trimEnd()}\n`;
  return [...lines.slice(0, at), starter.trimEnd(), ...lines.slice(at + 1)].join("\n");
}

/** Step `step` (from 1) of `tutorial`. A step that does not exist is a RangeError. */
export function stepOf(tutorial: Tutorial, step: number): Step {
  const s = Number.isInteger(step) ? tutorial.steps[step - 1] : undefined;
  if (!s) throw new RangeError(`${tutorial.id} has steps 1 to ${tutorial.steps.length}, not ${step}`);
  return s;
}
