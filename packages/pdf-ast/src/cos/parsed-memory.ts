import type { PdfCosNode } from "../ast.js";
import type { PdfFileSource } from "../source.js";

// Values keep their source admission by default. Internal consumers may retire
// a complete parse only after discarding every descendant of that value.
export const parsedValueMemory = new WeakMap<PdfCosNode, {
  source: Partial<Pick<PdfFileSource, "releaseMemory">>;
  bytes: number;
}>();

export function retireParsedValue(value: PdfCosNode | undefined): void {
  if (!value) return;
  const memory = parsedValueMemory.get(value);
  if (!memory) return;
  parsedValueMemory.delete(value);
  memory.source.releaseMemory?.(memory.bytes);
}
