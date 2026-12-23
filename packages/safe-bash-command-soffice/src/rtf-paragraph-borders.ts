import type {RetainedParagraphBox} from "./retained-blocks.js";

export function rtfParagraphBox(edges: number, widths: readonly number[], spaces: readonly number[]): RetainedParagraphBox | undefined {
  if (!edges) return undefined;
  const borders: RetainedParagraphBox["borders"] = {};
  const padding: RetainedParagraphBox["padding"] = {};
  for (const [index, edge] of (["top", "bottom", "left", "right"] as const).entries())
    if (edges & (1 << index)) {
      borders[edge] = {width: (widths[index] ?? 8) / 8, color: "000000", style: "single"};
      if (spaces[index]) padding[edge] = spaces[index]!;
    }
  return {borders, padding};
}

export function rtfParagraphBordersXml(box: RetainedParagraphBox | undefined): string {
  if (!box) return "";
  return `<w:pBdr>${(["top", "left", "bottom", "right"] as const).map(edge => {
    const border = box.borders[edge];
    return border ? `<w:${edge} w:val="single" w:sz="${border.width * 8}" w:space="${box.padding[edge] ?? 0}" w:color="${border.color}"/>` : "";
  }).join("")}</w:pBdr>`;
}
