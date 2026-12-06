// The Learn tab: tutorials in which the reader writes an extension (extend/), step by
// step. It opens on the list of tutorials (extend/tutorials/). A tutorial's page has
// its steps (locked, open or passed), the current step's instructions, an editor
// with the reader's code, Run checks and their results, and, once a step's checks
// pass, Next step and Try it in a query; also Reset step, Show solution and the
// Reference of the extension API.
//
// The checks run in a check worker the page stops after 20 s (checks-client.ts), so
// code that never ends can't hang the page. Code whose checks passed can be
// installed into the engine's worker (the Session's installExtension), where what it
// adds (its functions and rules) works in every query tab. Nothing can stop code
// there, so the page installs only code that passed its last run: on "Try it in a
// query", and at load (installSavedCode), from what learn-state.ts kept in
// localStorage.

import { useEffect, useRef } from "preact/hooks";
import { CodeEditor, type LineError } from "../editor.ts";
import { browserRunner, runStepChecks, type StepCheckResult } from "../checks-client.ts";
import { call } from "../rpc.ts";
import { messageOf } from "../../core/errors.ts";
import { API_DOCS, API_TYPES } from "../../extend/api.ts";
import { inlineSpans, parseInstructions } from "./instructions.ts";
import { stepOf, type Tutorial } from "../../extend/tutorial.ts";
import { TUTORIALS } from "../../extend/tutorials/index.ts";
import {
  afterRun, currentStep, edited, errorLines, freshState, openStep, readState, resetStep, stepStatus, writeState, type LearnState,
} from "./learn-state.ts";
import { S, toast, update } from "./store.ts";
import { newQuery } from "./query.tsx";
import { refreshTables } from "./tables.tsx";
import { Spinner } from "./logo.tsx";

/** A tutorial open on the tab. */
interface Page {
  readonly tutorial: Tutorial;
  state: LearnState;
  /** The step shown. */
  step: number;
  /** The results of the latest run of checks, and the step it ran. */
  run: { readonly step: number; readonly results: readonly StepCheckResult[] } | null;
  /** The lines the latest run's errors are at, marked in the editor. */
  marks: readonly LineError[];
  running: boolean;
  /** The reference solution of the step shown, when it is shown. */
  solution: string | null;
  reference: boolean;
}

let page: Page | null = null;
/** What the tab is waiting for while it opens a tutorial (null: nothing). */
let loading: string | null = null;
/** The tutorial whose code is installed in the engine, if any. */
let installed: string | null = null;
/** Whether the page told the reader that the browser does not keep their code. */
let toldUnsaved = false;

const texts = new Map<string, string>();

/** A file of a tutorial (its starter or a solution), as `npm run build` copied it. */
async function tutorialFile(tutorial: Tutorial, file: string): Promise<string> {
  const path = `tutorials/${tutorial.id}/${file}`;
  const known = texts.get(path);
  if (known !== undefined) return known;
  const res = await fetch(new URL(path, location.href));
  if (!res.ok) throw new Error(`could not fetch ${path}: HTTP ${res.status}; reload the page and try again`);
  const text = await res.text();
  texts.set(path, text);
  return text;
}

function save(p: Page): void {
  if (writeState(localStorage, p.tutorial, p.state) || toldUnsaved) return;
  toldUnsaved = true;
  toast("This browser does not keep your code (storage is turned off or full): it is lost when the page is reloaded.");
}

/** Shows the Learn tab, on the tutorial `id` if one is given, else on the list. */
export async function openLearn(id?: string): Promise<void> {
  S.tab = "learn";
  const tutorial = TUTORIALS.find((t) => t.id === id);
  if (!tutorial) {
    page = null;
    return update();
  }
  if (page?.tutorial === tutorial) return update();
  loading = `Opening ${tutorial.title}…`;
  page = null;
  update();
  try {
    const state = readState(localStorage, tutorial) ?? freshState(await tutorialFile(tutorial, tutorial.starter));
    page = { tutorial, state, step: currentStep(state), run: null, marks: [], running: false, solution: null, reference: false };
  } catch (e) {
    toast(`The tutorial could not be opened: ${messageOf(e)}`);
  } finally {
    loading = null;
  }
  update();
}

/** At load: installs into the engine the code of the first tutorial whose code
 * passed its last run of checks, and refreshes the functions the page knows. Code
 * that failed, or that the page stopped, is not installed: it might hang the engine. */
export async function installSavedCode(): Promise<void> {
  for (const tutorial of TUTORIALS) {
    const state = readState(localStorage, tutorial);
    if (!state?.lastRunPassed) continue;
    try {
      await call("installExtension", state.code, tutorial.id);
      installed = tutorial.id;
      S.info = await call("info");
    } catch (e) {
      toast(`Your code of "${tutorial.title}" could not be installed for queries: ${messageOf(e)}`);
    }
    return;
  }
}

function goStep(p: Page, step: number): void {
  p.state = openStep(p.tutorial, p.state, step);
  p.step = step;
  p.solution = null;
  save(p);
  update();
}

async function runChecks(p: Page): Promise<void> {
  const code = p.state.code;
  const step = p.step;
  p.running = true;
  update();
  try {
    const results = await runStepChecks(p.tutorial, step, code, browserRunner());
    p.run = { step, results };
    p.state = afterRun(p.tutorial, p.state, step, code, results);
    p.marks = errorLines(results);
    save(p);
  } catch (e) {
    toast(`The checks could not run: ${messageOf(e)}`);
  } finally {
    p.running = false;
    update();
  }
}

function onEdit(p: Page, code: string): void {
  const before = p.state.lastRunPassed;
  p.state = edited(p.state, code);
  save(p);
  if (p.state.lastRunPassed !== before) update();
}

function reset(p: Page): void {
  if (!confirm(`Put back the code step ${p.step} started with? Your changes since then are lost.`)) return;
  p.state = resetStep(p.state, p.step);
  p.marks = [];
  save(p);
  update();
}

async function toggleSolution(p: Page): Promise<void> {
  if (p.solution !== null) {
    p.solution = null;
    return update();
  }
  try {
    p.solution = await tutorialFile(p.tutorial, stepOf(p.tutorial, p.step).solution);
  } catch (e) {
    toast(messageOf(e));
  }
  update();
}

const taxiLoaded = () => !!S.catalog.tables["trips"]?.some((c) => c.name === "pickup_time");

/** Installs the code into the engine, loads the NYC taxi tables if they are
 * missing, creates the tutorial's example tables that are missing (the Session leaves
 * a table that exists as it is), and opens the step's example in a new query tab. */
async function tryIt(p: Page): Promise<void> {
  if (S.busy) return toast("Another operation is still running; try again when it's done.");
  const step = p.step;
  // busy for the whole of it, so a second click can't start a second install
  S.busy = true;
  update();
  try {
    try {
      await call("installExtension", p.state.code, p.tutorial.id);
    } catch (e) {
      return toast(`Your code could not be installed for queries: ${messageOf(e)}`);
    }
    installed = p.tutorial.id;
    S.info = await call("info");
    if (!taxiLoaded()) {
      try {
        await call("loadTaxi", null);
      } catch (e) {
        return toast(`The NYC taxi tables, which the example queries, could not be loaded: ${messageOf(e)}`);
      }
    }
    try {
      await call("createMissingTables", p.tutorial.exampleTables);
    } catch (e) {
      return toast(`The tutorial's example tables could not be created: ${messageOf(e)}`);
    }
    await refreshTables(); // and the functions completion offers, from S.info
  } catch (e) {
    return toast(`Try it in a query failed: ${messageOf(e)}`);
  } finally {
    S.busy = false;
    update();
  }
  newQuery(stepOf(p.tutorial, step).example, `Try step ${step}`);
}

// --- the views -------------------------------------------------------------------------

export function LearnTab() {
  if (loading !== null) return <div class="boot"><Spinner size={48}>{loading}</Spinner></div>;
  if (!page) return <TutorialList />;
  return <TutorialPage p={page} />;
}

function TutorialList() {
  return (
    <section class="panel stack">
      <h2>Learn: extend kostka</h2>
      <p class="note">In these tutorials you write TypeScript that adds to the engine, one step at a time. Each step has checks: the next step opens once they all pass. Your code is kept in this browser.</p>
      <div class="tour-cards">
        {TUTORIALS.map((t) => {
          const state = readState(localStorage, t);
          const done = state ? state.passed.length : 0;
          return (
            <button class="tour-card" data-tutorial={t.id} onClick={() => void openLearn(t.id)}>
              <span class="faint">{t.steps.length} steps{done ? ` · ${done} passed` : ""}</span>
              <b>{t.title}</b>
              <span class="note">{t.summary}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

const STATUS_LABEL = { locked: "locked", open: "open", passed: "passed" } as const;

function TutorialPage({ p }: { p: Page }) {
  const t = p.tutorial;
  const step = stepOf(t, p.step);
  const status = stepStatus(t, p.state.passed, p.step);
  const last = p.step === t.steps.length;
  const results = p.run?.step === p.step ? p.run.results : null;
  return (
    <div class="learn">
      <nav class="panel stack learn-steps" aria-label="Steps">
        <button class="link" onClick={() => void openLearn()}>← All tutorials</button>
        <h3>{t.title}</h3>
        <ol>
          {t.steps.map((s, i) => {
            const n = i + 1;
            const st = stepStatus(t, p.state.passed, n);
            const reachable = st !== "locked" && n <= p.state.starts.length + 1;
            return (
              <li>
                <button class={`learn-step ${n === p.step ? "on" : ""}`} data-step={n} data-status={st} disabled={!reachable} onClick={() => goStep(p, n)}>
                  <span class={`chip ${st === "passed" ? "ok" : st === "open" ? "run" : ""}`}>{STATUS_LABEL[st]}</span> {s.title}
                </button>
              </li>
            );
          })}
        </ol>
        {installed === t.id && <p class="note"><b>Installed for queries:</b> your code as it last passed its checks.</p>}
      </nav>
      <div class="stack">
        <section class="panel stack">
          <h2>Step {p.step}: {step.title}</h2>
          <Instructions text={step.instructions} />
          <div class="note">It uses: {step.api.map((name) => {
            const doc = API_DOCS.find((d) => d.name === name);
            return <><code title={doc?.doc}>kostka.{name}</code>{" "}</>;
          })}</div>
        </section>
        <section class="panel stack">
          <div class={p.solution !== null ? "two" : ""}>
            <div class="stack">
              <span class="faint">Your code</span>
              <CodeBox doc={p.state.code} marks={p.marks} onChange={(code) => onEdit(p, code)} />
            </div>
            {p.solution !== null && (
              <div class="stack" data-learn="solution">
                <span class="faint">The reference solution after step {p.step} (read only)</span>
                <CodeBox doc={p.solution} marks={[]} readOnly />
              </div>
            )}
          </div>
          <div class="row">
            <button class="btn primary" data-learn="run" disabled={p.running} onClick={() => void runChecks(p)}>{p.running ? "Running the checks…" : "Run checks"}</button>
            {status === "passed" && !last && <button class="btn" data-learn="next" onClick={() => goStep(p, p.step + 1)}>Next step</button>}
            {status === "passed" && p.state.lastRunPassed && <button class="btn" data-learn="try" disabled={!S.ready || S.busy} onClick={() => void tryIt(p)}>Try it in a query</button>}
            <span class="grow" />
            <button class="btn small" data-learn="reset" onClick={() => reset(p)}>Reset step</button>
            <button class="btn small" data-learn="solution-toggle" onClick={() => void toggleSolution(p)}>{p.solution !== null ? "Hide solution" : "Show solution"}</button>
            <button class="btn small" data-learn="reference-toggle" onClick={() => { p.reference = !p.reference; update(); }}>{p.reference ? "Hide reference" : "Reference"}</button>
          </div>
          {p.running && <Spinner>Running step {p.step}'s checks, and every earlier step's…</Spinner>}
          {results && <Results results={results} step={p.step} />}
          {status === "passed" && last && p.state.lastRunPassed && <p class="note">You have finished this tutorial: your code works in queries on every engine once you click Try it in a query.</p>}
        </section>
        {p.reference && <Reference />}
      </div>
    </div>
  );
}

/** A step's instructions, in the format instructions.ts reads. */
function Instructions({ text }: { text: string }) {
  return (
    <div class="explain learn-instructions">
      {parseInstructions(text).map((b) => {
        switch (b.kind) {
          case "heading": return <h4><Inline text={b.text} /></h4>;
          case "paragraph": return <p><Inline text={b.text} /></p>;
          case "list": return <ul>{b.items.map((i) => <li><Inline text={i} /></li>)}</ul>;
          case "code": return <pre class="learn-code">{b.text}</pre>;
          default: {
            const never: never = b;
            return never;
          }
        }
      })}
    </div>
  );
}

/** Text with its inline code (between backticks) set as code. */
function Inline({ text }: { text: string }) {
  return <>{inlineSpans(text).map((s) => (s.code ? <code>{s.text}</code> : s.text))}</>;
}

function Results({ results, step }: { results: readonly StepCheckResult[]; step: number }) {
  const passed = results.filter((r) => r.status === "passed").length;
  return (
    <div class="stack" data-learn="results">
      <b>{passed} of {results.length} checks passed</b>
      <ul class="learn-results">
        {results.map((r) => (
          <li data-status={r.status}>
            <span class={`chip ${r.status === "passed" ? "ok" : r.status === "stopped" ? "warn" : "bad"}`}>{r.status}</span> {r.check}
            {r.step !== step && <span class="faint"> (step {r.step})</span>}
            {r.status !== "passed" && <pre class="error">{r.message}{r.status === "failed" && r.line !== null ? `\n(line ${r.line}, marked in the editor)` : ""}</pre>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Reference() {
  return (
    <section class="panel stack" data-learn="reference">
      <h3>Reference: the <code>kostka</code> object</h3>
      <p class="note">Your <code>install(kostka)</code> is given this object. It is frozen: you add to kostka only through it.</p>
      <dl class="learn-reference">
        {API_DOCS.map((d) => <><dt><code>kostka.{d.name}</code> <span class="faint">{d.signature}</span></dt><dd><Inline text={d.doc} /></dd></>)}
      </dl>
      <h3>The types it takes</h3>
      <dl class="learn-reference">
        {API_TYPES.map((d) => <><dt><code>{d.name}</code></dt><dd><pre class="learn-code">{d.signature}</pre>{d.doc}</dd></>)}
      </dl>
    </section>
  );
}

/** The code editor, as a component: `doc` replaces its text when it changes. */
function CodeBox({ doc, marks, onChange, readOnly = false }: { doc: string; marks: readonly LineError[]; onChange?: (t: string) => void; readOnly?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const ed = useRef<CodeEditor | null>(null);
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    if (!host.current) return;
    ed.current = new CodeEditor(host.current, { doc, readOnly, onChange: (t) => cb.current?.(t) });
    return () => ed.current?.destroy();
  }, []);
  useEffect(() => {
    if (ed.current) ed.current.text = doc;
  }, [doc]);
  useEffect(() => ed.current?.markErrors(marks), [marks]);
  return <div ref={host} class="codeed" data-learn={readOnly ? "solution-editor" : "editor"} />;
}
