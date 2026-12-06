// The tutorials there are, in the order the Learn tab lists them. Each is a folder
// here (see ../tutorial.ts for what it holds).

import type { Tutorial } from "../tutorial.ts";
import { PRUNING_RANGES } from "./pruning-ranges/tutorial.ts";
import { RANGE_JOIN } from "./range-join/tutorial.ts";
import { TIMESTAMP_DIFF } from "./timestamp-diff/tutorial.ts";

export const TUTORIALS: readonly Tutorial[] = [TIMESTAMP_DIFF, PRUNING_RANGES, RANGE_JOIN];
