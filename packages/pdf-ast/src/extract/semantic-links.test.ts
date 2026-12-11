import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../index.js";

const uri = "https://example.org/help?a=1&b=2";

it("attaches a URI annotation without Contents to its visible glyph range", () => {
  const bytes = new Uint8Array(readFileSync(new URL("./fixtures/uri-label.pdf", import.meta.url)));
  const original = bytes.slice();
  const doc = PdfDocument.load(bytes);
  expect(doc.getPage(0).getDisplayList().annotations).toMatchObject([{ uri, contents: undefined }]);
  expect(doc.toSemanticAst()).toEqual([
    { kind: "paragraph", text: "Contact support", links: [{ start: 8, end: 15, uri }] },
  ]);
  expect(bytes).toEqual(original);
});

it.each([undefined, "A tooltip, not the visible label"])("uses visible text even with Contents=%s", contents => {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText("Contact support today", { x: 72, y: 720, size: 12 });
  const glyphs = page.getDisplayList().glyphs.slice(8, 15);
  const rect = [Math.min(...glyphs.map(g => g.bbox[0])), Math.min(...glyphs.map(g => g.bbox[1])), Math.max(...glyphs.map(g => g.bbox[2])), Math.max(...glyphs.map(g => g.bbox[3]))] as const;
  page.addLinkAnnotation({ rect, uri, contents });
  expect(PdfDocument.load(doc.save()).toSemanticAst()).toEqual([
    { kind: "paragraph", text: "Contact support today", links: [{ start: 8, end: 15, uri }] },
  ]);
});

it("does not invent text for annotations outside visible glyphs", () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText("Contact support", { x: 72, y: 720, size: 12 });
  page.addLinkAnnotation({ rect: [72, 400, 200, 420], uri, contents: "Invisible label" });
  expect(PdfDocument.load(doc.save()).toSemanticAst()).toEqual([
    { kind: "paragraph", text: "Contact support" },
  ]);
});

it("matches partial words by geometry and does not link identical text elsewhere", () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText("support support!", { x: 72, y: 720, size: 12 });
  const glyphs = page.getDisplayList().glyphs.slice(8, 11);
  page.addLinkAnnotation({ uri, rect: [
    Math.min(...glyphs.map(g => g.bbox[0])), Math.min(...glyphs.map(g => g.bbox[1])),
    Math.max(...glyphs.map(g => g.bbox[2])), Math.max(...glyphs.map(g => g.bbox[3])),
  ] });
  doc.addPage([612, 792]).drawText("support support!", { x: 72, y: 720, size: 12 });
  expect(PdfDocument.load(doc.save()).toSemanticAst()).toEqual([
    { kind: "paragraph", text: "support support!", links: [{ start: 8, end: 11, uri }] },
    { kind: "paragraph", text: "support support!" },
  ]);
});

it("keeps a multiword heading label as one hyperlink", () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText("Contact support", { x: 72, y: 720, size: 24 });
  page.addLinkAnnotation({ uri, rect: [70, 700, 400, 750] });
  expect(PdfDocument.load(doc.save()).toSemanticAst()).toEqual([
    { kind: "heading", level: 1, text: "Contact support", links: [{ start: 0, end: 15, uri }] },
  ]);
});
