import { describe, expect, it } from "vitest";
import { cosName, dictGet, dictSet } from "./ast.js";
import { PdfDocument } from "./document.js";
import { concatByteArrays } from "./cos/writer.js";

function input(catalogVersion?: string): Uint8Array {
  const doc = PdfDocument.create();
  doc.setVersion("1.4");
  doc.addPage().drawText("Version upgrade", { x: 20, y: 20 });
  if (catalogVersion) dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Version", cosName(catalogVersion));
  return doc.save();
}

function catalogVersion(doc: PdfDocument): string | undefined {
  const version = dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "Version");
  return version?.kind === "name" ? version.decoded : undefined;
}

async function save(doc: PdfDocument, streamed: boolean, incremental: boolean): Promise<Uint8Array> {
  if (!streamed) return doc.save({ incremental });
  const chunks: Uint8Array[] = [];
  for await (const chunk of doc.saveStream({ incremental, chunkBytes: 17 })) {
    expect(chunk.length).toBeLessThanOrEqual(17);
    chunks.push(chunk);
  }
  return concatByteArrays(chunks);
}

describe.each([false, true])("PDF version saves, streamed=%s", streamed => {
  it.each([undefined, "1.6"])("preserves an incremental upgrade over catalog %s", async version => {
    const original = input(version);
    const doc = PdfDocument.load(original);
    doc.setVersion("1.7");
    doc.setTitle("edited-incremental");
    const output = await save(doc, streamed, true);
    expect(output.subarray(0, original.length)).toEqual(original);
    const loaded = PdfDocument.load(output);
    expect(catalogVersion(loaded)).toBe("1.7");
    expect(loaded.cos.getInfoString("Title")).toBe("edited-incremental");
    expect(loaded.extractText()).toContain("Version upgrade");
  });

  it.each([undefined, "1.6", "2.0"])("retains unchanged catalog %s", async version => {
    const doc = PdfDocument.load(input(version));
    doc.setVersion("1.4");
    const loaded = PdfDocument.load(await save(doc, streamed, true));
    expect(loaded.getVersion()).toBe("1.4");
    expect(catalogVersion(loaded)).toBe(version);
  });

  it.each([undefined, "1.6"])("preserves full-save upgrades over catalog %s", async version => {
    const doc = PdfDocument.load(input(version));
    doc.setVersion("1.7");
    expect(PdfDocument.load(await save(doc, streamed, false)).getVersion()).toBe("1.7");
  });

  it("does not lower a higher catalog version during an upgrade", async () => {
    const doc = PdfDocument.load(input("2.0"));
    doc.setVersion("1.7");
    expect(catalogVersion(PdfDocument.load(await save(doc, streamed, true)))).toBe("2.0");
  });

  it("saves new documents with the requested version", async () => {
    const doc = PdfDocument.create();
    doc.addPage();
    doc.setVersion("2.0");
    const loaded = PdfDocument.load(await save(doc, streamed, true));
    expect(catalogVersion(loaded) ?? loaded.getVersion()).toBe("2.0");
  });

  it("preserves an upgrade when incremental saving falls back without source bytes", async () => {
    const doc = PdfDocument.load(input());
    const emptySource = new Uint8Array();
    Object.defineProperty(doc.cos, "bytes", { value: emptySource });
    doc.setVersion("1.7");
    expect(PdfDocument.load(await save(doc, streamed, true)).getVersion()).toBe("1.7");
  });
});
