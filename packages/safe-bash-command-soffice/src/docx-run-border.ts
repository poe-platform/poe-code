import type { DocxStoryLine } from "./docx-stories.js";
import { docxFontHeight, docxParagraphAscent } from "./docx-font-height.js";
import { docxCharacterSpacing, docxRunWidth } from "./docx-run-size.js";
import { docxParagraphBorder, type DocxParagraphBorder } from "./docx-paragraph-borders.js";

/** Character borders share size/color/spacing validation with single paragraph borders. */
export function docxRunBorder(style: string | undefined, size: string | undefined, color: string | undefined, space: string | undefined): DocxParagraphBorder | undefined {
  if (style !== "single" && style !== "dashed") return undefined;
  const border = docxParagraphBorder("single", size, color, space)!;
  return style === "dashed" ? {...border, style} : border;
}

/** Compact key for the bounded run/word tables: RGB, eighth-point width, five-bit padding, dashed flag. */
export function packRunBorder(border: DocxParagraphBorder | undefined): bigint {
  return border ? BigInt(parseInt(border.color, 16)) | BigInt(border.width * 8) << 24n | BigInt(border.space) << 32n | (border.style === "dashed" ? 1n << 37n : 0n) : 0n;
}
export function unpackRunBorder(value: bigint): DocxParagraphBorder | undefined {
  return value ? {color: Number(value & 0xffffffn).toString(16).padStart(6, "0"), width: Number(value >> 24n & 255n) / 8, space: Number(value >> 32n & 31n), ...(value & 1n << 37n ? {style: "dashed" as const} : {})} : undefined;
}
export function sameRunBorder(a: DocxParagraphBorder | undefined, b: DocxParagraphBorder | undefined): boolean {
  return a?.style === b?.style && a?.width === b?.width && a?.space === b?.space && a?.color.toLowerCase() === b?.color.toLowerCase();
}
/** Writer's inclusive portion rectangle ends one twip before the next edge. */
export function runBorderLines(border: DocxParagraphBorder, left: number, right: number, top: number, bottom: number) {
  const half = border.width / 2;
  return [
    [left, top - half, right - 0.05, top - half],
    [right - half - 0.05, top, right - half - 0.05, bottom + 0.05],
    [right - 0.05, bottom + half + 0.05, left, bottom + half + 0.05],
    [left + half, bottom + 0.05, left + half, top]
  ] as const;
}

/** Join matching story borders across paint runs, using their original font portion bounds. */
export function* docxStoryBorderLines<Image>(line: DocxStoryLine<Image>, left: number, baseline: number) {
  for (let index = 0; index < line.runs.length; index++) {
    const first = line.runs[index]!;
    if (!("text" in first) || !first.border || !first.text) continue;
    const border = first.border, clearance = border.width + border.space;
    let right = first.x, ascent = 0, descent = 0;
    for (; index < line.runs.length; index++) {
      const run = line.runs[index]!;
      if (!("text" in run) || !sameRunBorder(border, run.border)) { index--; break; }
      const size = run.size ?? 11, portionSize = run.escapementSize ?? size;
      const rise = run.escapementSize === undefined ? run.baselineRise ?? 0 : 0;
      const above = docxParagraphAscent(portionSize, run.bold, run.italic, run.fontFamily);
      ascent = Math.max(ascent, above + rise + clearance);
      descent = Math.max(descent, docxFontHeight(portionSize, run.bold, run.italic, run.fontFamily) - above - rise + clearance);
      right = run.x + docxRunWidth(run.text, size, !!run.bold, !!run.italic, run.fontFamily, run.autoKerning) * (run.horizontalScale ?? 100) / 100
        + docxCharacterSpacing(run.characterSpacing, size) * Math.max(0, [...run.text].length - 1);
    }
    const stroke = {r: parseInt(border.color.slice(0, 2), 16) / 255, g: parseInt(border.color.slice(2, 4), 16) / 255, b: parseInt(border.color.slice(4, 6), 16) / 255};
    for (const [x1, y1, x2, y2] of runBorderLines(border, left + first.x - clearance, left + right + clearance, baseline + ascent, baseline - descent))
      yield {x1, y1, x2, y2, stroke, strokeWidth: border.width};
  }
}
