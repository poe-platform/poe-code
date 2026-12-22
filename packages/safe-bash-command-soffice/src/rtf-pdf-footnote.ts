import {docxFootnoteParagraph, footnoteHeight, type FootnoteLine} from "./docx-footnotes.js";
import {docxFontHeight, rtfSubscript, rtfSuperscript} from "./docx-font-height.js";
import type {DocxFontFamily} from "./docx-run-font.js";
import {DocxStoryLines, type DocxStoryStyle} from "./docx-stories.js";
import type {RtfTextStep} from "./rtf-text.js";

/** Both PDF entry points use the same page-bounded note wrapping and metrics. */
export class RtfPdfFootnote {
  private readonly lines: FootnoteLine[] = [];
  private readonly layout: DocxStoryLines;
  private firstLine = 0;
  private started = false;
  private paragraphStyle: Extract<RtfTextStep, {kind: "footnote-text"}>["style"];
  private font: DocxStoryStyle = {size: 12};
  constructor(private readonly number: number, width: number, private readonly height: number) {
    this.layout = new DocxStoryLines(width, height);
  }
  add(step: Extract<RtfTextStep, {kind: "footnote-text"}>, fontFamily: DocxFontFamily): void {
    const style = step.style!;
    const size = style.size;
    const metrics = style.script ? (style.script === 1 ? rtfSuperscript : rtfSubscript)(size, style.bold, style.italic, fontFamily) : {size, baselineRise: 0};
    this.font = {fontFamily, bold: style.bold, italic: style.italic, autoKerning: style.autoKerning, ...metrics};
    if (!this.started) {
      if (!step.marker) this.layout.add(String(this.number), this.font);
      this.started = true;
    }
    this.paragraphStyle = style;
    this.layout.add(step.value, this.font);
  }
  endParagraph(): void {
    this.layout.endLine();
    const style = this.paragraphStyle;
    this.lines.push(...docxFootnoteParagraph(this.layout.lines.slice(this.firstLine), style?.lineSpacing,
      (style?.before ?? 0) / 20, (style?.after ?? 0) / 20, docxFontHeight(12), this.font));
    this.firstLine = this.layout.lines.length;
    if (footnoteHeight(this.lines) > this.height) throw new Error("RTF footnotes do not fit on the page");
  }
  finish(): FootnoteLine[] {
    if (!this.started) this.layout.add(String(this.number), this.font);
    this.endParagraph();
    return this.lines;
  }
}
