// timestamp_diff(unit, start, end): the number of whole units from start to end,
// rounded toward zero. Your extension: kostka runs its install(kostka) when it is
// loaded.
import type { Kostka } from "kostka";

export default function install(kostka: Kostka): void {
  // TODO: register timestamp_diff with kostka.functions.register, with the signature
  //   timestamp_diff(unit string, start timestamp, end timestamp) → int
  // A timestamp is a number: whole microseconds since 1970-01-01 (kostka.time has
  // the microseconds in a second, a minute, an hour and a day).
}

// @step 2
