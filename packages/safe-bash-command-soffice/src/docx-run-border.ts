import type { DocxStoryLine } from "./docx-stories.js";
import { docxFontHeight, docxParagraphAscent, docxPosition } from "./docx-font-height.js";
import { docxCharacterSpacing, docxRunWidth } from "./docx-run-size.js";
import { docxParagraphBorder, type DocxParagraphBorder } from "./docx-paragraph-borders.js";

export interface DocxRunBorder extends Omit<DocxParagraphBorder, "style"> { style?: "double" | "dashed" | "dotted" | "thick" | "dotDotDash" | "dotDash" }

// Retain an authored none/nil for editable exports without creating PDF paint.
export const noRunBorder = 7n << 37n;

export function docxRunBorder(style: string | undefined, size: string | undefined, color: string | undefined, space: string | undefined): DocxRunBorder | undefined {
  if (style !== "single" && style !== "double" && style !== "dashed" && style !== "dotted" && style !== "thick" && style !== "dotDotDash" && style !== "dotDash") return undefined;
  const border = docxParagraphBorder("single", size, color, space)!;
  // Thick borders double the authored width; double borders reserve both strokes and their gap.
  return style === "thick" ? {...border, style, width: border.width * 2} : style === "double" ? {...border, style, width: border.width * 3} : style === "dashed" || style === "dotted" || style === "dotDotDash" || style === "dotDash" ? {...border, style} : border;
}

/** Compact key for the bounded run/word tables: RGB, eighth-point width (one component for double), five-bit padding, style. */
export function packRunBorder(border: DocxRunBorder | undefined): bigint {
  return border ? BigInt(parseInt(border.color, 16)) | BigInt((border.style === "double" ? border.width / 3 : border.width) * 8) << 24n | BigInt(border.space) << 32n | (border.style === "double" ? 1n : border.style === "dashed" ? 3n : border.style === "dotted" ? 2n : border.style === "thick" ? 4n : border.style === "dotDash" ? 6n : border.style === "dotDotDash" ? 5n : 0n) << 37n : 0n;
}
export function unpackRunBorder(value: bigint): DocxRunBorder | undefined {
  if (value === noRunBorder) return undefined;
  const style = value >> 37n === 1n ? "double" : value >> 37n === 3n ? "dashed" : value >> 37n === 2n ? "dotted" : value >> 37n === 4n ? "thick" : value >> 37n === 5n ? "dotDotDash" : value >> 37n === 6n ? "dotDash" : undefined;
  return value ? {...(style ? {style} : {}), color: Number(value & 0xffffffn).toString(16).padStart(6, "0"), width: Number(value >> 24n & 255n) / 8 * (style === "double" ? 3 : 1), space: Number(value >> 32n & 31n)} : undefined;
}
export function sameRunBorder(a: DocxRunBorder | undefined, b: DocxRunBorder | undefined): boolean {
  return a?.style === b?.style && a?.width === b?.width && a?.space === b?.space && a?.color.toLowerCase() === b?.color.toLowerCase();
}
/** Writer's inclusive portion rectangle ends one twip before the next edge. */
export function* runBorderLines(border: DocxRunBorder, left: number, right: number, top: number, bottom: number) {
  const width = border.style === "double" ? border.width / 3 : border.width, half = width / 2;
  for (const inset of border.style === "double" ? [0, width * 2] : [0]) {
    yield [left + inset, top - inset - half, right - inset - 0.05, top - inset - half] as const;
    yield [right - inset - half - 0.05, top - inset, right - inset - half - 0.05, bottom + inset + 0.05] as const;
    yield [right - inset - 0.05, bottom + inset + half + 0.05, left + inset, bottom + inset + half + 0.05] as const;
    yield [left + inset + half, bottom + inset + 0.05, left + inset + half, top - inset] as const;
  }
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
      // Explicit positions expand the portion; automatic scripts retain the source font band.
      const rise = run.position === undefined && run.escapementSize === undefined ? run.baselineRise ?? 0 : 0;
      const above = docxParagraphAscent(portionSize, run.bold, run.italic, run.fontFamily);
      const portion = run.position === undefined
        ? {ascent: above, descent: docxFontHeight(portionSize, run.bold, run.italic, run.fontFamily) - above}
        : docxPosition(run.position, portionSize, run.bold, run.italic, run.fontFamily);
      ascent = Math.max(ascent, portion.ascent + rise + clearance);
      descent = Math.max(descent, portion.descent - rise + clearance);
      right = run.x + docxRunWidth(run.text, run.layoutSize ?? size, !!run.bold, !!run.italic, run.fontFamily, run.autoKerning) * (run.horizontalScale ?? 100) / 100
        + docxCharacterSpacing(run.characterSpacing, size) * Math.max(0, [...run.text].length - 1) + (run.borderSpace ?? 0);
    }
    const stroke = {r: parseInt(border.color.slice(0, 2), 16) / 255, g: parseInt(border.color.slice(2, 4), 16) / 255, b: parseInt(border.color.slice(4, 6), 16) / 255};
    for (const [x1, y1, x2, y2] of runBorderLines(border, left + first.x - clearance, left + right + clearance, baseline + ascent, baseline - descent))
      yield {x1, y1, x2, y2, stroke, style: border.style, strokeWidth: border.style === "double" ? border.width / 3 : border.width};
  }
}

export function docxRunBorderXml(border: DocxRunBorder | undefined, none = false): string {
  return border ? `<w:bdr w:val="${border.style ?? "single"}" w:sz="${border.width * 8 / (border.style === "double" ? 3 : border.style === "thick" ? 2 : 1)}" w:space="${border.space}" w:color="${border.color}"/>` : none ? '<w:bdr w:val="none"/>' : "";
}
