import { docxRunColor } from "./docx-color.js";

/** The underline kind and its optional paint are independent run properties. */
export function docxRunUnderline(value: string | undefined): number {
  if (value === "none" || value === "off" || value === "false" || value === "0") return 0;
  if (value === "words") return 3;
  if (value === "wave") return 4;
  if (value !== undefined && value !== "single" && value !== "double")
    throw new Error("Unsupported DOCX run underline: expected single, double, words, wave or none");
  return value === "double" ? 2 : 1;
}

export function docxRunUnderlineColor(value: string | undefined, themed: boolean): string | undefined {
  if (value === "auto" || value === undefined && !themed) return undefined;
  try { return docxRunColor(value, themed); }
  catch { throw new Error("Unsupported DOCX run underline color: expected six-digit RGB or auto"); }
}

/** Paint word-only underlines without splitting the shaped text or its layout runs. */
export function* wordUnderlineRanges(text: string, measure: (text: string) => number): Generator<[number, number]> {
  let left: number | undefined, x = 0, previous = "", previousWidth = 0;
  for (const character of text) {
    if (!character.trim()) {
      if (left !== undefined) yield [left, x];
      left = undefined;
    }
    const width = measure(character);
    if (previous) x += measure(previous + character) - previousWidth - width;
    if (character.trim()) left ??= x;
    x += width; previous = character; previousWidth = width;
  }
  if (left !== undefined) yield [left, x];
}

/** Hard blanks are separate Writer painting portions, without changing text layout. */
export function* waveUnderlineRanges(text: string, measure: (text: string) => number, spacing = 0): Generator<[number, number]> {
  if (!text.includes("\u00a0")) {
    if (text) yield [0, measure(text) + [...text].length * spacing];
    return;
  }
  let left = 0, x = 0, previous = "", previousWidth = 0;
  for (const character of text) {
    const width = measure(character);
    if (previous) x += measure(previous + character) - previousWidth - width;
    if (character === "\u00a0" && x > left) { yield [left, x]; left = x; }
    x += width + spacing;
    if (character === "\u00a0") { yield [left, x]; left = x; }
    previous = character; previousWidth = width;
  }
  if (x > left) yield [left, x];
}
