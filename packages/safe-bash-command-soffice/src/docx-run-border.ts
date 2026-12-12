import type { DocxParagraphBorder } from "./docx-paragraph-borders.js";

/** Compact key for the bounded run/word tables: RGB, eighth-point width, padding. */
export function packRunBorder(border: DocxParagraphBorder | undefined): bigint {
  return border ? BigInt(parseInt(border.color, 16)) | BigInt(border.width * 8) << 24n | BigInt(border.space) << 32n : 0n;
}
export function unpackRunBorder(value: bigint): DocxParagraphBorder | undefined {
  return value ? {color: Number(value & 0xffffffn).toString(16).padStart(6, "0"), width: Number(value >> 24n & 255n) / 8, space: Number(value >> 32n)} : undefined;
}
export function sameRunBorder(a: DocxParagraphBorder | undefined, b: DocxParagraphBorder | undefined): boolean {
  return a?.width === b?.width && a?.space === b?.space && a?.color.toLowerCase() === b?.color.toLowerCase();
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
