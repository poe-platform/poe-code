import { InvalidHandleError } from "./errors.js";
import { child } from "./masters.js";
import { notesBody, setSpeakerText, speakerText, validateNotesText } from "./notes.js";
import type { PartView } from "./package-view.js";
import type { SlideShapeOwner } from "./slide-model.js";

export class NotesTextFrame {
  constructor(private readonly owner: SlideShapeOwner) {}
  get text(): string {
    const doc = this.owner.read();
    const text = speakerText(doc, notesBody(doc));
    if (text === null) throw new InvalidHandleError();
    return text;
  }
  set text(value: string) {
    validateNotesText(value);
    const doc = this.owner.read();
    const body = notesBody(doc);
    if (!body || !child(body, "txBody")) throw new InvalidHandleError();
    const a = doc.root.name.namespace.includes("purl.oclc.org")
      ? "http://purl.oclc.org/ooxml/drawingml/main"
      : "http://schemas.openxmlformats.org/drawingml/2006/main";
    this.owner.write(setSpeakerText(doc, value, a));
  }
}

export class NotesSlide {
  constructor(private readonly owner: SlideShapeOwner) {}
  get part(): PartView {
    this.owner.read();
    return this.owner.part!;
  }
  get notes_text_frame(): NotesTextFrame | null {
    const body = notesBody(this.owner.read());
    return body && child(body, "txBody") ? new NotesTextFrame(this.owner) : null;
  }
}
