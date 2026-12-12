import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encoder = new TextEncoder();
const source = new Uint8Array(readFileSync(new URL("./fixtures/pdf-watermark.docx", import.meta.url)));
async function convert(input: Uint8Array, watermark: unknown, route: "sync" | "file" | "command", extra = {}) {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({Watermark: watermark, ...extra})}`, "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(files.get("/input.docx"), input);
    return PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8.0.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// The supplied fixture is Letter (612x792), despite the original report calling it A4.
for (const route of ["sync", "file", "command"] as const) {
  for (const [text, size, x, y] of [["DRAFT", 237, 217, 791], ["FINAL", 279, 201, 792]] as const) {
    it(`paints the fitted green translucent ${text} watermark (${route})`, async () => {
      const plain = await convert(source, undefined, route), pdf = await convert(source, {type: "string", value: text}, route);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      const marks = display.glyphs.filter(g => g.fontSize > 100);
      assert.equal(marks.map(g => g.unicode).join(""), text);
      assert.equal(page.width, plain.getPage(0).width);
      assert.equal(page.height, plain.getPage(0).height);
      assert.deepEqual(display.glyphs.filter(g => g.fontSize < 100).map(g => [g.unicode, g.matrix, g.color]),
        plain.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.matrix, g.color]));
      for (const mark of marks) assert.deepEqual(mark.color, {r: 0, g: 1, b: 0});
      const resources = page.getResourcesDict();
      const states = pdf.cos.resolveDict(dictGet(resources, "ExtGState"))!;
      const alpha = pdf.cos.resolveDict(dictGet(states, "WatermarkAlpha"))!;
      const opacity = dictGet(alpha, "ca");
      assert.equal(opacity?.kind === "number" && opacity.value, 0.5);
      assert.equal(marks[0]!.fontSize, size);
      assert.ok(Math.abs(marks[0]!.matrix[4] - x) <= 1);
      assert.ok(Math.abs(marks[0]!.matrix[5] - y) <= 1);
      assert.ok(marks[0]!.matrix[1] < 0 && Math.abs(marks[0]!.matrix[0]) < 0.001);
      assert.match(new TextDecoder().decode(page.getRawContentStream()), /\/Artifact\s*<<[^>]*\/Subtype\s*\/Watermark/);
      assert.equal(display.images.length, 0);
    });
  }
  it(`adds nothing for empty, absent, or non-string watermarks (${route})`, async () => {
    const plain = await convert(source, undefined, route);
    for (const option of ["", {type: "string", value: ""}, null, 42]) {
      const pdf = await convert(source, option, route);
      assert.deepEqual(pdf.getPage(0).getRawContentStream(), plain.getPage(0).getRawContentStream());
    }
  });
}

const pages = createStoredZipArchive({"word/document.xml": encoder.encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
  '<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>Portrait body</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Landscape body</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr></w:body></w:document>')});
it("fits each selected page using its own dimensions and the requested text", async () => {
  const pdf = await convert(pages, "REVIEW", "command", {PageRange: "2,1,2", UseTaggedPDF: true});
  assert.equal(pdf.pageCount, 3);
  for (const [index, page] of pdf.getPages().entries()) {
    const marks = page.evaluateDisplayList().glyphs.filter(g => g.fontSize > 100);
    assert.equal(marks.map(g => g.unicode).join(""), "REVIEW");
    const portrait = index === 1;
    assert.equal(page.height > page.width, portrait);
    assert.ok(portrait ? marks[0]!.matrix[1] < 0 : marks[0]!.matrix[0] > 0);
    assert.ok(Math.abs(portrait ? marks[0]!.matrix[0] : marks[0]!.matrix[1]) < 0.001);
  }
});

for (const cancel of [false, true]) it(`preserves source and destination when watermark output ${cancel ? "is cancelled" : "fails"}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("watermark write interrupted");
  const sentinel = encoder.encode("existing PDF");
  await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", sentinel);
  const write = PagedStorage.prototype.write;
  let intercepted = false, stderr = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, "watermark storage writes remain bounded");
    if (new TextDecoder().decode(bytes).includes("/Subtype /Watermark")) {
      intercepted = true;
      if (cancel) controller.abort(reason); else throw reason;
    }
    return write.call(this, position, bytes);
  });
  try {
    const run = runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"Watermark":"DRAFT"}', "/input.docx"], {filesystem: fs, signal: controller.signal, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (cancel) await assert.rejects(run, error => error === reason);
    else {const result = await run; assert.equal(result.exitCode, 1); assert.match(stderr, /watermark write interrupted/);}
    assert.equal(intercepted, true);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), sentinel);
  } finally {await fs.destroy();}
});
