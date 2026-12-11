import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, type PdfCosRef, type ParsedCosDocument } from "@poe-code/pdf-ast";

/** The buffered writer needs only the open ancestors (at most nine Word levels). */
export class PdfOutline {
  private readonly ancestors: {level: number; ref: PdfCosRef}[] = [];
  constructor(private readonly document: ParsedCosDocument) {}
  add(level: number, title: string, page: PdfCosRef, y: number): void {
    const doc = this.document;
    if (!this.ancestors.length) {
      const ref = doc.allocateObject(cosDict({Type: cosName("Outlines")}));
      dictSet(doc.resolveDict(doc.rootRef)!, "Outlines", ref);
      this.ancestors.push({level: 0, ref});
    }
    while (this.ancestors.at(-1)!.level >= level) this.ancestors.pop();
    const parent = this.ancestors.at(-1)!.ref, dictionary = doc.resolveDict(parent)!;
    const bytes = new Uint8Array(2 + title.length * 2), view = new DataView(bytes.buffer);
    view.setUint16(0, 0xfeff);
    for (let i = 0; i < title.length; i++) view.setUint16(2 + i * 2, title.charCodeAt(i));
    const entry = cosDict({Parent: parent, Title: cosString(bytes), Dest: cosArray([page, cosName("XYZ"), {kind: "null"}, cosNumber(y), {kind: "null"}])});
    const ref = doc.allocateObject(entry), previous = dictGet(dictionary, "Last");
    if (previous) { dictSet(entry, "Prev", previous); dictSet(doc.resolveDict(previous)!, "Next", ref); }
    else dictSet(dictionary, "First", ref);
    dictSet(dictionary, "Last", ref);
    for (const ancestor of this.ancestors) {
      const node = doc.resolveDict(ancestor.ref)!, count = dictGet(node, "Count");
      dictSet(node, "Count", cosNumber((count?.kind === "number" ? count.value : 0) + 1));
    }
    this.ancestors.push({level, ref});
  }
}
