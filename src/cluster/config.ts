// The settings of the simulated cluster a query runs on, and the IO profiles it
// prices IO with. Every engine runs on the same cluster:
//
// - Nodes: `nodes` simulated machines, each with `cores` cores, a network interface
//   and a local disk (node.ts). An engine starts its own threads on them.
// - CPU time is measured (the time the engine's code actually ran, with
//   performance.now()) or, with cpu: "model", computed from the cost model (core/cost.ts),
//   which makes every run take the same simulated time.
// - IO time is computed from bytes and an IOProfile: each node's local disk
//   (what engines spill or write there), the network (between nodes, and to the
//   scheduler), and shared table storage, which scans read over the network: a table
//   read is priced by the slower of the two.
// - Memory and disk: each node has a capacity of each, as accounts (account.ts) that
//   only reserve and free bytes; what spills is each engine's decision.

export interface IOProfile {
  readonly name: string;
  readonly label: string;
  readonly storageMBs: number;
  readonly storageLatencyMs: number;
  readonly diskMBs: number;
  readonly diskLatencyMs: number;
  readonly networkMBs: number;
  readonly networkLatencyMs: number;
}

/** A node's own devices: its local disk and its network interface. */
export type Device = "disk" | "network";

/** Simulated ns to move `bytes` in one request: the latency, then the bytes at `mbs`
 * MB/s (0: no cost). */
function cost(latencyMs: number, mbs: number, bytes: number): number {
  return Math.round(latencyMs * 1e6 + (mbs ? (bytes / (mbs * 1e6)) * 1e9 : 0));
}

/** Simulated ns to move `bytes` on a node's device in one request. */
export function ioCost(p: IOProfile, device: Device, bytes: number): number {
  return cost(p[`${device}LatencyMs`], p[`${device}MBs`], bytes);
}

/** Simulated ns to read `bytes` of table storage in one request: it comes over the
 * node's network, so at the slower of the storage's and the network's bandwidth,
 * after the storage's latency. A bandwidth of 0 costs nothing, so it never is the
 * slower one. */
export function tableReadCost(p: IOProfile, bytes: number): number {
  const rates = [p.storageMBs, p.networkMBs].filter((mbs) => mbs > 0);
  return cost(p.storageLatencyMs, rates.length ? Math.min(...rates) : 0, bytes);
}

export const IO_PROFILES: Record<string, IOProfile> = Object.fromEntries([
  { name: "cloud", label: "Cloud: object storage 200 MB/s over a 1 Gbit/s network, SSD 500 MB/s", storageMBs: 200, storageLatencyMs: 5, diskMBs: 500, diskLatencyMs: 0.1, networkMBs: 125, networkLatencyMs: 0.5 },
  { name: "fast", label: "Fast: storage 2000 MB/s over a 10 Gbit/s network, NVMe disks", storageMBs: 2000, storageLatencyMs: 0.2, diskMBs: 3000, diskLatencyMs: 0.02, networkMBs: 1250, networkLatencyMs: 0.05 },
  { name: "slow", label: "Slow: remote storage 50 MB/s over a 100 Mbit/s network, HDD 150 MB/s", storageMBs: 50, storageLatencyMs: 20, diskMBs: 150, diskLatencyMs: 5, networkMBs: 12.5, networkLatencyMs: 1 },
  { name: "none", label: "No IO cost: CPU time only", storageMBs: 0, storageLatencyMs: 0, diskMBs: 0, diskLatencyMs: 0, networkMBs: 0, networkLatencyMs: 0 },
].map((p) => [p.name, p]));

export interface ClusterConfig {
  /** Simulated machines. */
  readonly nodes: number;
  /** Cores per node: each does one thread's CPU work at a time. */
  readonly cores: number;
  /** Each node's memory. */
  readonly memoryMB: number;
  /** Each node's local disk, where state waiting for its readers spills. */
  readonly diskMB: number;
  readonly io: string;
  readonly batchRows: number;
  /** A partition with more rows is cut into several units of work (where the engine
   * allows it). */
  readonly splitRows: number;
  /** Where CPU time comes from: measured as the operators run, or the cost model. */
  readonly cpu: CpuMode;
}

export type CpuMode = "measured" | "model";
export const CPU_MODES: readonly { name: CpuMode; label: string; doc: string }[] = [
  { name: "measured", label: "Measured", doc: "CPU time is the time each operator's code actually took in this browser (performance.now()). It varies between runs, and so may the schedule." },
  { name: "model", label: "Cost model", doc: "CPU time is computed from rows and a per-row cost of each kind of work, so every run of a query takes the same simulated time and has the same schedule." },
];

export const NODE_COUNTS = [1, 2, 4, 8] as const;
export const MEMORY_OPTIONS_MB = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256] as const;
export const DISK_OPTIONS_MB = [1, 2, 4, 8, 16, 32, 64, 128, 256, 1024] as const;
export const BATCH_SIZES = [1024, 4096, 8192, 16384, 65536] as const;
export const DEFAULT_CLUSTER: ClusterConfig = { nodes: 1, cores: 1, memoryMB: 2, diskMB: 16, io: "cloud", batchRows: 4096, splitRows: 65536, cpu: "measured" };

/** Cluster settings as a query gives them: any of them. A query's options may come
 * from JSON, so other keys can be there too: clusterConfig refuses them. */
export type ClusterInput = Partial<ClusterConfig>;

const SETTINGS: readonly string[] = Object.keys(DEFAULT_CLUSTER);

/** The cluster a query runs on: the defaults, overridden by `input`, checked. A key
 * that is not a cluster setting fails with a RangeError that lists the settings. */
export function clusterConfig(input: ClusterInput = {}): ClusterConfig {
  for (const key of Object.keys(input)) {
    if (!SETTINGS.includes(key)) throw new RangeError(`the cluster has no setting ${JSON.stringify(key)}: its settings are ${SETTINGS.join(", ")}`);
  }
  return checkCluster({ ...DEFAULT_CLUSTER, ...input });
}

export function checkCluster(c: ClusterConfig): ClusterConfig {
  const fail = (m: string) => {
    throw new RangeError(m);
  };
  if (!Number.isInteger(c.nodes) || c.nodes < 1 || c.nodes > 64) fail(`nodes must be 1 to 64, got ${c.nodes}`);
  if (!Number.isInteger(c.cores) || c.cores < 1 || c.cores > 64) fail(`cores must be 1 to 64, got ${c.cores}`);
  if (!(c.memoryMB > 0)) fail(`memory must be positive, got ${c.memoryMB}`);
  if (!(c.diskMB > 0)) fail(`disk must be positive, got ${c.diskMB}`);
  if (!IO_PROFILES[c.io]) fail(`io must be one of ${Object.keys(IO_PROFILES).join(", ")}, got ${c.io}`);
  if (!Number.isInteger(c.batchRows) || c.batchRows < 1) fail(`batch rows must be a positive int, got ${c.batchRows}`);
  if (!Number.isInteger(c.splitRows) || c.splitRows < 1) fail(`splitRows must be a positive int, got ${c.splitRows}`);
  if (!CPU_MODES.some((m) => m.name === c.cpu)) fail(`cpu must be one of ${CPU_MODES.map((m) => m.name).join(", ")}, got ${c.cpu}`);
  return c;
}
