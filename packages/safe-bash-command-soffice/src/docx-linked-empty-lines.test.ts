import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFBool, PDFDict, PDFDocument, PDFName} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-linked-empty-lines/reference.json" with {type: "json"};

// Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8 selection rectangles.
// Recorded paint includes the qualified command empty-break metrics.
for (const route of ["command", "sync"] as const) for (const expected of reference)
for (const tagged of ["linked-empty-double-spacing", "linked-empty-exact-30pt", "linked-atleast30"].includes(expected.id) ? [false, true] : [false])
it(`selects source-owned DOCX line boxes (${expected.id}, ${route}, tagged ${tagged})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-linked-empty-lines/${expected.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/input.docx", input);
    const format = tagged ? 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":true}}' : expected.format;
    const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const output = route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf");
    const pdf = PdfDocument.load(output), independent = await PDFDocument.load(output);
    assert.equal(pdf.pageCount, expected.pages.length);
    assert.equal(independent.catalog.has(PDFName.of("StructTreeRoot")), format !== "pdf");
    if (format !== "pdf") assert.equal(independent.catalog.lookup(PDFName.of("MarkInfo"), PDFDict)
      .lookup(PDFName.of("Marked"), PDFBool).asBoolean(), true);
    for (let page = 0; page < pdf.pageCount; page++) {
      const current = pdf.getPage(page), display = current.evaluateDisplayList(), baseline = expected.pages[page]!;
      const before = baseline.before[route];
      // Authored break metrics now give leading empty lines the command placement.
      const placed = route === "sync" && ["leading-empty-owned", "leading-double"].includes(expected.id) ? baseline.before.command : before;
      if (format === "pdf") assert.equal(createHash("sha256").update(current.getRawContentStream()).digest("hex"), before.contentSHA256,
        "recorded content operators include qualified empty-break placement");
      assert.equal(display.glyphs.length, placed.glyphs.length);
      for (const [index, glyph] of display.glyphs.entries()) {
        const wanted = placed.glyphs[index]!;
        assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color], wanted.slice(0, 4));
        for (const [actual, expected] of [[glyph.matrix, wanted[4]], [glyph.bbox, wanted[5]]] as const) {
          assert.ok(Array.isArray(expected));
          actual.forEach((value, edge) => assert.ok(Math.abs(value - expected[edge]!) < 0.000001));
        }
      }
      const links = display.annotations.map(({uri, rect}) => ({uri, rect})).sort((a, b) => b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0]);
      assert.equal(links.length, baseline.links.length, "reference annotation count, including empty selections");
      for (const [index, link] of links.entries()) {
        const wanted = baseline.links[index]!;
        assert.equal(link.uri, wanted.uri);
        for (const edge of [0, 1, 2, 3]) assert.ok(Math.abs(link.rect[edge]! - wanted.rect[edge]!) < 0.001,
          `page ${page}, annotation ${index}, edge ${edge}`);
      }
    }
  } finally {await fs.destroy();}
});

for (const failure of ["output limit", "cancellation"]) it(`keeps linked-empty input and previous PDF atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-linked-empty-lines/linked-blank-line.docx", import.meta.url)));
  const previous = Uint8Array.of(91, 92, 93), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/output/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/output/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});
