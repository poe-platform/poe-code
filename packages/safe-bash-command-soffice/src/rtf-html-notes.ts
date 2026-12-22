import {escapeHtmlText} from "./html-escape.js";
import {htmlNoteAnchor} from "./html-note.js";
import type {RtfTextStep} from "./rtf-text.js";

export function rtfHtmlNote(step: Extract<RtfTextStep, {kind: "footnote-start" | "footnote-text" | "footnote-paragraph" | "footnote-end"}>): string {
  if (step.kind === "footnote-start") return `<div id="sd${step.noteKind}${step.id}"><p>${htmlNoteAnchor(step.noteKind, step.id, step.label!, true)}`;
  if (step.kind === "footnote-end") return "</p></div>\n";
  if (step.kind === "footnote-paragraph") return "</p><p>";
  return escapeHtmlText(step.value).replaceAll("\n", "<br>");
}
