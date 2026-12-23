import {escapeHtmlText} from "./html-escape.js";
import type {RetainedCommentMark} from "./retained-docx-comments.js";
import type {RtfTextStep, RtfCommentDestination} from "./rtf-text.js";

type Mark = Pick<RetainedCommentMark, "offset" | "kind" | "id">;
export function docxCommentMark({id, kind}: Pick<Mark, "id" | "kind">): string {
  return (kind === "point" ? "" : `<w:commentRange${kind === "start" ? "Start" : "End"} w:id="${id}"/>`)
    + (kind === "start" ? "" : `<w:r><w:commentReference w:id="${id}"/></w:r>`);
}
const escaped = (value: string) => escapeHtmlText(value).replaceAll('"', "&quot;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;");
const body = (value: string) => escapeHtmlText(value).replaceAll("\n", '</w:t><w:br/><w:t xml:space="preserve">').replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">');

/** Buffered API counterpart of the retained comment importer. */
export class RtfDocxComments {
  readonly marks = new Map<number, (Mark & {reference?: string})[]>();
  private readonly references = new Map<string, number>();
  private readonly notes: {contents: string; author: string; date: string}[] = [];
  private destination: RtfCommentDestination = "annotation";
  private value = "";
  private author = "";
  private initials = "";
  private date = "";
  private reference: string | undefined;
  private paragraphs: string[] = [];
  private contents = "";
  private id = 0;
  xml = "";
  private cursor = 0;
  private block = -1;
  step(step: Extract<RtfTextStep, {kind: "comment-destination" | "comment-text" | "comment-paragraph" | "comment-date"}>, block: number, offset: number) {
    if (step.kind === "comment-text") {
      if (this.destination === "annotation") this.contents += step.value;
      else this.value += step.value;
    } else if (step.kind === "comment-date") this.date = step.value;
    else if (step.kind === "comment-paragraph") {this.paragraphs.push(this.contents); this.contents = "";}
    else if (step.active) {this.destination = step.destination; this.value = "";}
    else if (step.destination === "annotation") {
      this.paragraphs.push(this.contents);
      this.notes.push({contents: this.paragraphs.join("\n"), author: this.author,
        date: this.date ? `D:${this.date.replaceAll("-", "").replaceAll(":", "").replace("T", "")}` : ""});
      if (this.reference !== undefined) this.references.set(this.reference, this.id);
      else this.add(block, {offset, kind: "point", id: this.id});
      this.xml += `<w:comment w:id="${this.id++}" w:author="${escaped(this.author)}" w:initials="${escaped(this.initials)}"${this.date ? ` w:date="${escaped(this.date)}"` : ""}>`
        + this.paragraphs.map(value => `<w:p><w:r><w:t xml:space="preserve">${body(value)}</w:t></w:r></w:p>`).join("") + "</w:comment>";
      this.paragraphs = []; this.contents = this.author = this.initials = this.date = ""; this.reference = undefined;
    } else {
      if (this.destination === "atnauthor") this.author = this.value;
      else if (this.destination === "atnid") this.initials = this.value;
      else if (this.destination === "atnref") this.reference = this.value;
      else this.add(block, {offset, kind: this.destination === "atrfstart" ? "start" : "end", id: 0, reference: this.value});
      this.destination = "annotation";
    }
  }
  private add(block: number, mark: Mark & {reference?: string}) {
    const marks = this.marks.get(block) ?? []; marks.push(mark); this.marks.set(block, marks);
  }
  pdf(block: number) {
    return (this.marks.get(block) ?? []).flatMap(mark => {
      if (mark.kind === "start") return [];
      const id = mark.reference === undefined ? mark.id : this.references.get(mark.reference);
      return id === undefined ? [] : [{offset: mark.offset, ...this.notes[id]!}];
    });
  }
  text(block: number, value: string, offset: number, opening: string): string {
    if (block !== this.block) {this.block = block; this.cursor = 0;}
    const marks = this.marks.get(block) ?? [];
    let result = "", start = 0;
    while (this.cursor < marks.length && marks[this.cursor]!.offset <= offset + value.length) {
      const mark = marks[this.cursor++]!, id = mark.reference === undefined ? mark.id : this.references.get(mark.reference);
      if (id === undefined) continue;
      const end = Math.max(start, mark.offset - offset);
      result += body(value.slice(start, end)) + "</w:t></w:r>" + docxCommentMark({...mark, id}) + opening;
      start = end;
    }
    return result + body(value.slice(start));
  }
}
