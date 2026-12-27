import type { Value } from './value.js';

/** Sourced regular files remove NULs before parsing, retaining original addresses. */
export function sourceInput(source: Value): { omitted: Set<number>; end: number; binary: boolean; empty: boolean } {
  const omitted = new Set<number>();
  let end = source.length;
  for (let index = 0; index < source.length; index++) {
    if (source[index] !== '\0' && source[index] !== 0) continue;
    omitted.add(index);
    if (omitted.size > 256) return { omitted, end, binary: true, empty: true };
    // Bash retains the byte immediately following a removed NUL without
    // inspecting it again. A retained NUL ends the effective source text.
    index++;
    if (source[index] === '\0' || source[index] === 0) end = Math.min(end, index);
  }
  let first = 0;
  while (omitted.has(first)) first++;
  return { omitted, end, binary: false, empty: first >= end };
}
