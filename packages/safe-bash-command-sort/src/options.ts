import { UsageError, integer, value, type ParsedOptions } from "safe-bash-io-engine/internal";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { defaultSortLimits, type SortLimits } from "./records.js";

export interface SortCommandsOptions {
  readonly limits?: Partial<SortLimits>;
  readonly replace?: boolean;
}

function bufferSize(text: string, budget: number): number {
  const suffix = text.at(-1)?.toUpperCase();
  let bytes: number;
  if (suffix === "%") {
    const percent = text.slice(0, -1);
    if (!percent || [...percent].some(character => !"0123456789.+".includes(character))) throw new UsageError(`invalid number '${text}'`);
    bytes = Math.floor(Number(percent) / 100 * budget);
  } else {
    const exponent = suffix === undefined ? -1 : "BKMGTPEZYRQ".indexOf(suffix);
    bytes = exponent < 0 ? integer(text) * 1024 : integer(text.slice(0, -1)) * 1024 ** exponent;
  }
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new UsageError(`invalid sort buffer size '${text}'`);
  // The CLI size is a batching hint; the storage implementation needs 1 MiB.
  return Math.max(1024 * 1024, bytes);
}

export function resolveSortLimits(supplied: Partial<SortLimits> = {}, parsed?: ParsedOptions): SortLimits {
  const limits = { ...defaultSortLimits, ...supplied };
  const memory = parsed && value(parsed, "S");
  if (memory !== undefined) limits.memoryBytes = bufferSize(memory, limits.memoryBytes ?? 2 * defaultStorageCacheBytes);
  for (const [option, key] of [["max-input-bytes", "maxInputBytes"], ["max-records", "maxRecords"], ["batch-size", "mergeFanIn"]] as const) {
    const selected = parsed && value(parsed, option);
    if (selected !== undefined) limits[key] = integer(selected, key === "mergeFanIn" ? 2 : 0);
  }
  if (limits.memoryBytes !== undefined && (!Number.isSafeInteger(limits.memoryBytes) || limits.memoryBytes < 1024 * 1024)) throw new UsageError("sort memory budget must be at least 1048576 bytes");
  if (!Number.isSafeInteger(limits.mergeFanIn) || limits.mergeFanIn < 2 || limits.mergeFanIn > 32) throw new UsageError("sort merge fan-in must be between 2 and 32");
  for (const key of ["maxInputBytes", "maxRecords"] as const) {
    if (limits[key] !== Infinity && (!Number.isSafeInteger(limits[key]) || limits[key] < 0)) throw new UsageError(`invalid sort ${key}`);
  }
  return limits;
}
