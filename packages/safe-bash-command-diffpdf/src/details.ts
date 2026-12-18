import type { PdfMemoryBudget } from "@poe-code/pdf-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

// Trim equal ends before allocating a bounded LCS matrix. This keeps a small
// edit in a long page cheap, without a quadratic allocation for unrelated pages.
export async function describeChanges(old: string[], next: string[], unit: "lines" | "words" | "characters", maxCells: number, signal: AbortSignal, memory?: PdfMemoryBudget): Promise<string[]> {
  let work = 0;
  let start = 0, oldEnd = old.length, nextEnd = next.length;
  while (start < oldEnd && start < nextEnd && old[start] === next[start]) {
    start++;
    if (++work % 4096 === 0) await yieldTurn(signal);
  }
  while (oldEnd > start && nextEnd > start && old[oldEnd - 1] === next[nextEnd - 1]) {
    oldEnd--; nextEnd--;
    if (++work % 4096 === 0) await yieldTurn(signal);
  }
  const rows = oldEnd - start, columns = nextEnd - start, width = columns + 1;
  const cells = (rows + 1) * width;
  if (rows && columns && cells > maxCells) throw new RangeError("diffpdf: detail comparison cell limit exceeded");
  if (rows && columns) memory?.reserve(cells * Uint32Array.BYTES_PER_ELEMENT);
  const matrix = rows && columns ? new Uint32Array(cells) : undefined;
  if (matrix) for (let a = rows - 1; a >= 0; a--) {
    for (let b = columns - 1; b >= 0; b--) {
      matrix[a * width + b] = old[start + a] === next[start + b]
        ? 1 + matrix[(a + 1) * width + b + 1]!
        : Math.max(matrix[(a + 1) * width + b]!, matrix[a * width + b + 1]!);
      if (++work % 4096 === 0) await yieldTurn(signal);
    }
  }
  const output: string[] = [];
  const append = (sign: string, tokens: string[], from: number, to: number) => {
    if (from === to) return;
    const range = from + 1 === to ? `${to}` : `${from + 1}-${to}`;
    let bytes = 256 + (to - from) * 32;
    for (let index = from; index < to; index++) bytes += tokens[index]!.length * 32;
    memory?.reserve(bytes);
    const changed = tokens.slice(from, to);
    output.push(`${sign} ${unit} ${range}: ${JSON.stringify(unit === "characters" ? changed.join("") : changed)}\n`);
  };
  let a = start, b = start, oldStart = a, nextStart = b;
  while (a < oldEnd || b < nextEnd) {
    if (a < oldEnd && b < nextEnd && old[a] === next[b]) {
      append("-", old, oldStart, a); append("+", next, nextStart, b);
      a++; b++; oldStart = a; nextStart = b;
    } else if (a < oldEnd && (b === nextEnd || matrix![(a - start + 1) * width + b - start]! >= matrix![(a - start) * width + b - start + 1]!)) {
      a++;
    } else {
      b++;
    }
    if (++work % 4096 === 0) await yieldTurn(signal);
  }
  append("-", old, oldStart, a); append("+", next, nextStart, b);
  signal.throwIfAborted();
  return output;
}
