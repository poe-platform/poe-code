import { DocxStoryLines } from "./docx-stories.js";

/** Plain notes only: reject structures whose visible content we cannot lay out. */
export function validateNoteElement(name: string, value: string | undefined, kind: "footnote" | "endnote"): void {
  if ([kind, "p", "r", "t", `${kind}Ref`, "pPr", "rPr"].includes(name)) return;
  const style = kind === "footnote" ? "Footnote" : "Endnote";
  if (name === "pStyle" && value === `${style}Text` || name === "rStyle" && value === `${style}Reference`) return;
  throw new Error(`Unsupported DOCX ${kind} content: ${name}`);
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
