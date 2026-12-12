import type { DocxStoryLine } from "./docx-stories.js";

export type FootnoteLine = string | DocxStoryLine<never>;

/** Reject structures whose visible content we cannot lay out. */
export function validateNoteElement(name: string, kind: "footnote" | "endnote"): void {
  if ([kind, "p", "r", "t", `${kind}Ref`, "pPr", "rPr", "pStyle", "rStyle", "rFonts"].includes(name)) return;
  throw new Error(`Unsupported DOCX ${kind} content: ${name}`);
}
