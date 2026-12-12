import { odtLength } from "./odt-length.js";

/** Resolve one named ODF pattern; definitions remain in caller-backed storage. */
export function odfStrokeDash(attributes: Record<string, string>, width: number): number[] {
  const counts = [Number(attributes.dots1 ?? 0), Number(attributes.dots2 ?? 0)];
  if (counts.some(count => !Number.isSafeInteger(count) || count < 0) || counts[0]! + counts[1]! > 64)
    throw new Error("Invalid ODF stroke dash: expected at most 64 dots/dashes");
  // LibreOffice XDash's minimum absolute dash and hairline width, in points.
  const minimum = 26.95 * 72 / 2540, lineWidth = width || minimum;
  // ODF imports stroke widths as integer hundredths of a millimetre before
  // resolving percentages. Keep this metric local to relative dash lengths.
  const relativeWidth = Math.round(width * 2540 / 72) * 72 / 2540 || minimum;
  const length = (value: string) => {
    const relative = value.endsWith("%");
    const amount = relative ? Number(value.slice(0, -1)) : odtLength(value);
    if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid ODF stroke dash length");
    const result = relative ? (amount || 100) * relativeWidth / 100 : amount === 0 ? lineWidth : Math.max(minimum, amount);
    if (!Number.isFinite(result)) throw new Error("Invalid ODF stroke dash length");
    return result;
  };
  const gap = length(attributes.distance ?? "0.2mm"), pattern: number[] = [];
  for (const [index, count] of counts.entries()) {
    if (!count) continue;
    const dash = length(attributes[`dots${index + 1}-length`] ?? "0pt");
    for (let repeat = 0; repeat < count; repeat++) pattern.push(dash, gap);
  }
  return pattern;
}
