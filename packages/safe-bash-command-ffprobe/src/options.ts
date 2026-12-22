import type { MediaResourceLimits } from "@poe-code/mp4-ast";

export function parseMaxAlloc(value: string): number {
  const bytes = value.trim() ? Number(value) : NaN;
  if (!Number.isSafeInteger(bytes) || bytes < 0)
    throw new Error("-max_alloc requires a nonnegative safe integer");
  return bytes;
}

/** Normalize registration limits without evaluating the media engines. */
export function resolveFfprobeLimits(options: MediaResourceLimits | undefined) {
  const limits = { ...options };
  for (const value of [limits.maxInputBytes, limits.maxOutputBytes]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError("Invalid ffprobe limit");
  }
  return limits;
}

export const writerOptionAliases = new Map([
  ["nk", "nokey"],
  ["nw", "noprint_wrappers"],
  ["p", "print_section"],
  ["s", "item_sep"],
  ["h", "hierarchical"],
  ["c", "compact"],
  ["e", "escape"],
  ["q", "fully_qualified"],
  ["x", "xsd_strict"],
  ["sv", "string_validation"],
  ["svr", "string_validation_replacement"]
]);
