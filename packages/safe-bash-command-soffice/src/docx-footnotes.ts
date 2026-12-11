import { DocxStoryLines } from "./docx-stories.js";

/** Plain notes only: reject structures whose visible content we cannot lay out. */
export function validateFootnoteElement(name: string, value?: string): void {
  if (["footnote", "p", "r", "t", "footnoteRef", "pPr", "rPr"].includes(name)) return;
  if (name === "pStyle" && value === "FootnoteText" || name === "rStyle" && value === "FootnoteReference") return;
  throw new Error(`Unsupported DOCX footnote content: ${name}`);
}

export function footnoteLines(text: string, number: number, width: number, height: number): string[] {
  try {
    const lines = new DocxStoryLines(width, height);
    lines.add(`[${number}] ${text.trim()}`); lines.endLine();
    return lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join(""));
  } catch {
    throw new Error("Unsupported DOCX footnote: note does not fit on the page");
  }
}
