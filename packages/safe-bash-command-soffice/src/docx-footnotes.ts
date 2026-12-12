import type { DocxStoryLine } from "./docx-stories.js";

export type FootnoteLine = string | (DocxStoryLine<never> & {descent?: number});

/** Reject structures whose visible content we cannot lay out. */
export function validateNoteElement(name: string, kind: "footnote" | "endnote", value?: string): void {
  if ([kind, "p", "r", "t", `${kind}Ref`, "pPr", "rPr", "pStyle", "rStyle", "rFonts", "sz"].includes(name)) return;
  if (kind === "endnote" && (name === "spacing" || name === "br" && value === "page" ||
      name === "pageBreakBefore" && [undefined, "0", "1", "false", "true", "off", "on"].includes(value))) return;
  throw new Error(`Unsupported DOCX ${kind} content: ${name}`);
}

export function validateNoteSetting(name: string, value: string | undefined, kind: "footnote" | "endnote"): void {
  if (kind === "endnote" && name === "pos" && (value === "docEnd" || value === "sectEnd")) return;
  throw new Error(`Unsupported DOCX ${kind} settings: ${name}`);
}

export function footnoteHeight(lines: readonly FootnoteLine[]): number {
  return lines.reduce((height, line) => height + (typeof line === "string" ? 15 : line.height), 0);
}

/** ODT anchors the final font descent; DOCX retains its baseline anchor. */
export function footnoteBaselines(lines: readonly FootnoteLine[], bottom: number): number[] {
  const baselines = new Array<number>(lines.length);
  let y = bottom, nextAscent = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    const descent = typeof line === "string" ? 11 * 0.25 : line.descent ?? line.runs.reduce((maximum, run) => "text" in run ? Math.max(maximum, (run.size ?? 11) * 0.25) : maximum, 0);
    if (index < lines.length - 1) y += nextAscent + descent;
    else if (typeof line !== "string" && line.descent !== undefined) y += descent;
    baselines[index] = y;
    nextAscent = (typeof line === "string" ? 15 : line.height) - descent;
  }
  return baselines;
}
