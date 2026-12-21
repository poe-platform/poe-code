import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument, type PdfPlacedGlyph} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive} from "./index.js";

import {docxDocumentPrefix, docxDocumentSuffix, docxMetadata} from "./docx-parts.js";

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: string, extension: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-hebrew-italic/hebrew-detail-${name}.${extension}`, import.meta.url)));
// Recorded LibreOffice WASM 24.8.8.0 PDFs, converter 2.7.2 wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare transformed outlines
// relative to each glyph origin, independently of rounded PDF placement.
function outline(glyph: PdfPlacedGlyph) {
  assert.ok(glyph.outline?.segments.length);
  return glyph.outline.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
    [key, typeof value === "number" ? Math.round((value - (key.startsWith("x") ? glyph.matrix[4] : glyph.baselineY)) * 1000) : value])));
}

for (const direction of ["ltr", "rtl"]) for (const posture of ["plain", "italic", "bolditalic", "westernitalic", "reset", "italic-only"]) {
  const name = `${direction}-${posture}`;
  test(`Hebrew ${name} matches WASM outlines across all four APIs`, async () => {
    const input = await fixture(name, "docx"), original = input.slice();
    const reference = PdfDocument.load(await fixture(name, "pdf")).getPage(0).evaluateDisplayList().glyphs.filter(g => "אבג".includes(g.unicode) && g.unicode).sort((a, b) => a.unicode.localeCompare(b.unicode));
    assert.equal(reference.length, 3);
    for (const route of ["command", "sync", "async", "file"]) {
      const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const io = {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, io) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: io.stdout, stderr: io.stderr
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n").trim();
      assert.equal(text, posture === "italic-only" ? "אבג" : "ABC אבג DEF");
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => "אבג".includes(g.unicode) && g.unicode).sort((a, b) => a.unicode.localeCompare(b.unicode));
      assert.equal(glyphs.length, 3);
      assert.deepEqual(glyphs.map(outline), reference.map(outline), `${route}: original glyph outlines`);
      for (let i = 0; i < glyphs.length; i++) {
        assert.equal(glyphs[i]!.matrix[2], 0, "no synthetic Hebrew shear");
        assert.ok(Math.abs(glyphs[i]!.advanceWidth - reference[i]!.advanceWidth) < 0.025, "WASM advance");
        assert.ok(Math.abs(glyphs[i]!.baselineY - reference[i]!.baselineY) < 0.2, "WASM baseline");
      }
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      await fs.destroy();
    }
  });
}

for (const direction of ["ltr", "rtl"]) for (const [name, defaults, styles, paragraph, run, posture] of [
  ["document default", "<w:iCs/>", "", "", "", "italic"],
  ["inherited bold italic", "<w:bCs/><w:iCs/>", "", "", "", "bolditalic"],
  ["paragraph style", "", '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:iCs/></w:rPr></w:style>', '<w:pStyle w:val="P"/>', "", "italic"],
  ["character style", "", '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:bCs/><w:iCs/></w:rPr></w:style>', "", '<w:rStyle w:val="C"/>', "bolditalic"],
  ["character toggle", "<w:iCs/>", '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:iCs/></w:rPr></w:style>', "", '<w:rStyle w:val="C"/>', "plain"],
  ["direct reset", "<w:iCs/>", "", "", '<w:iCs w:val="false"/>', "plain"]
] as const) test(`Hebrew ${direction} resolves ${name} to the WASM outlines`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/><w:szCs w:val="22"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`),
    "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:pPr><w:bidi w:val="${direction === "rtl" ? 1 : 0}"/>${paragraph}</w:pPr><w:r><w:rPr>${run}</w:rPr><w:t>אבג</w:t></w:r></w:p>${docxDocumentSuffix}`)
  });
  const reference = PdfDocument.load(await fixture(`${direction}-${posture}`, "pdf")).getPage(0).evaluateDisplayList().glyphs.filter(g => "אבג".includes(g.unicode) && g.unicode).sort((a, b) => a.unicode.localeCompare(b.unicode));
  for (const route of ["sync", "async"]) {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()).sort((a, b) => a.unicode.localeCompare(b.unicode));
    assert.deepEqual(glyphs.map(outline), reference.map(outline));
    assert.ok(glyphs.every(g => g.matrix[2] === 0));
  }
});

for (const failure of ["limit", "cancel"] as const) test(`Hebrew italic ${failure} preserves source and previous output`, async () => {
  const input = await fixture("ltr-bolditalic", "docx"), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController();
  if (failure === "cancel") controller.abort();
  await assert.rejects(async () => createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "cancel" ? {name: "AbortError"} : /limit/i);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  await fs.destroy();
});
