// What an engine's runner (a kostka worker, a Spark executor) did, summed from the
// units it ran (state.units): how many, how long they took, and where their time went
// by category. The Workers and Executors tabs show it on each runner's card; it is
// apart from the drawing so it can be tested without a browser.

/** The fields of a unit (ExecState's UnitFrame, plus its time by category) the sum
 * reads. */
export interface RunnerUnit {
  readonly start_ms: number;
  readonly end_ms: number;
  /** Its time by category (cpu, storage, network, spill_write, spill_read), ms. */
  readonly time_ms: Readonly<Record<string, number>>;
}

/** A runner's units, summed. */
export interface RunnerTime {
  /** How many units it ran. */
  readonly runs: number;
  /** The sum of their times from start to end, ms. */
  readonly busy: number;
  /** The sum of their time in each category, ms. */
  readonly tm: Readonly<Record<string, number>>;
}

/** Sums the units that `isMine` picks. No units: 0 runs, 0 busy and no categories. */
export function timeByRunner<U extends RunnerUnit>(units: readonly U[], isMine: (u: U) => boolean): RunnerTime {
  const tm: Record<string, number> = {};
  let runs = 0, busy = 0;
  for (const u of units) {
    if (!isMine(u)) continue;
    runs++;
    busy += u.end_ms - u.start_ms;
    for (const [k, v] of Object.entries(u.time_ms)) tm[k] = (tm[k] ?? 0) + v;
  }
  return { runs, busy, tm };
}
