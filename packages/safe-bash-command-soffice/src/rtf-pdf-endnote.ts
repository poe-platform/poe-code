import type {RtfNoteStyle, RtfTextStep} from "./rtf-text.js";

/** Replay the separate note story through the existing endnote paragraph layout. */
export class RtfPdfEndnote {
  private first = true;
  private style: RtfNoteStyle;
  constructor(private readonly label: string, anchor: RtfNoteStyle) { this.style = anchor; }
  text(step: Extract<RtfTextStep, {kind: "footnote-text" | "footnote-paragraph" | "footnote-end"}>): Extract<RtfTextStep, {kind: "text"}> {
    const paragraphEnd = step.kind !== "footnote-text";
    if (step.kind === "footnote-text" && step.style) this.style = step.style;
    let value = paragraphEnd ? "\n" : step.value;
    if (this.first) {
      if (step.kind !== "footnote-text" || !step.marker) value = this.label + value;
      this.first = false;
    }
    return {kind: "text", border: 0, languageId: 0, languageAsianId: 0, languageCsId: 0, italicCs: false, boldCs: false, sizeCs: 12, fontCs: -1, ...this.style, value, paragraphEnd, outlineLevel: 0, pageBreakBefore: false, keepLines: false, keepNext: false, widowControl: false,
      leftIndent: 0, rightIndent: 0, firstLineIndent: 0, uri: 0, alignment: undefined, direction: "ltr", color: 0, autoColor: true,
      highlight: 0, shading: 0, characterSpacing: undefined, strike: false, underline: 0, baselineRise: 0};
  }
}
