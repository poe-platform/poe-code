import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { PdfWatermark } from "./pdf-watermark.js";

const encoder = new TextEncoder();
const source = new Uint8Array(readFileSync(new URL("./fixtures/pdf-watermark.docx", import.meta.url)));
async function convert(input: Uint8Array, watermark: unknown, route: "sync" | "command", extra = {}) {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({Watermark: watermark, ...extra})}`, "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(files.get("/input.docx"), input);
    return PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8.0.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// The supplied fixture is Letter (612x792), despite the original report calling it A4.
for (const route of ["sync", "command"] as const) {
  for (const [text, size, x, y] of [
    ["DRAFT", 237, 217, 791], ["FINAL", 279, 201, 792], ["AVATAR", 213, 226, 791],
    ["To To To", 214, 226, 791], ["CONFIDENTIAL COPY", 76, 277, 792],
    ["CONFIDENTIALCOPY", 77, 277, 788], ["REVIEW", 200, 230, 791]
  ] as const) {
    it(`paints the fitted green translucent ${text} watermark (${route})`, async () => {
      const plain = await convert(source, undefined, route), pdf = await convert(source, {type: "string", value: text}, route);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      const marks = display.glyphs.filter(g => g.color.g === 1);
      assert.equal(marks.map(g => g.unicode).join(""), text);
      assert.equal(page.width, plain.getPage(0).width);
      assert.equal(page.height, plain.getPage(0).height);
      assert.deepEqual(display.glyphs.filter(g => g.color.g !== 1).map(g => [g.unicode, g.matrix, g.color]),
        plain.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.matrix, g.color]));
      for (const mark of marks) assert.deepEqual(mark.color, {r: 0, g: 1, b: 0});
      const resources = page.getResourcesDict();
      const states = pdf.cos.resolveDict(dictGet(resources, "ExtGState"))!;
      const alpha = pdf.cos.resolveDict(dictGet(states, "WatermarkAlpha"))!;
      const opacity = dictGet(alpha, "ca");
      assert.equal(opacity?.kind === "number" && opacity.value, 0.5);
      assert.equal(marks[0]!.fontSize, size);
      assert.equal(marks[0]!.matrix[4], x);
      assert.equal(marks[0]!.matrix[5], y);
      // Recorded glyph origins verify fitting and painting use the same pairs,
      // including repeated pairs and the space before T.
      if (text === "AVATAR") assert.deepEqual(marks.map(g => g.matrix[5]), [791, 665, 538, 412, 298, 156]);
      if (text === "To To To") assert.deepEqual(marks.map(g => g.matrix[5]), [791, 684, 565, 509, 402, 283, 228, 121]);
      assert.ok(marks[0]!.matrix[1] < 0 && Math.abs(marks[0]!.matrix[0]) < 0.001);
      assert.match(new TextDecoder().decode(page.getRawContentStream()), /\/Artifact\s*<<[^>]*\/Subtype\s*\/Watermark/);
      assert.equal(display.images.length, 0);
    });
  }
  it(`adds nothing for empty, absent, or non-string watermarks (${route})`, async () => {
    // Empty FilterData enables tags; hold that independent option fixed.
    const plain = await convert(source, undefined, route, {UseTaggedPDF: false});
    for (const option of ["", {type: "string", value: ""}, null, 42]) {
      const pdf = await convert(source, option, route, {UseTaggedPDF: false});
      assert.deepEqual(pdf.getPage(0).getRawContentStream(), plain.getPage(0).getRawContentStream());
    }
  });
}

const pages = createStoredZipArchive({"word/document.xml": encoder.encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
  '<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>Portrait body</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Landscape body</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr></w:body></w:document>')});
for (const [text, size, y, origins] of [
  ["DRAFT", 237, 217, [1, 172.114, 343.228, 501.070, 645.640]],
  ["REVIEW", 200, 230, [1, 145.4, 278.6, 411.8, 467.2, 600.4]],
  ["AVATAR", 213, 226, [1, 127.309, 253.618, 379.927, 494.308, 636.166]],
  ["To To To", 214, 226, [1, 108, 226.984, 282.624, 389.624, 508.608, 564.248, 671.248]],
  ["café ΩЖ", 206, 229, [0, 103, 217.536, 274.598, 389.134, 446.196, 600.078]]
] as const) it(`matches fractional landscape glyph origins for ${text}`, async () => {
  const input = createStoredZipArchive({"word/document.xml": encoder.encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Landscape body</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr></w:body></w:document>')});
  const pdf = await convert(input, text, "command"), page = pdf.getPage(0);
  assert.deepEqual([page.width, page.height], [792, 612]);
  const marks = page.evaluateDisplayList().glyphs.filter(g => g.color.g === 1);
  assert.equal(marks.map(g => g.unicode).join(""), text);
  assert.equal(marks[0]!.fontSize, size);
  for (const [index, mark] of marks.entries()) {
    assert.equal(mark.matrix[5], y);
    assert.ok(Math.abs(mark.matrix[4] - origins[index]!) < 0.01, `${text} glyph ${index}: ${mark.matrix[4]} vs ${origins[index]}`);
    assert.ok(mark.matrix[0] > 0 && mark.matrix[1] === 0);
  }
});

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

it("streams long pair-adjusted watermarks in bounded chunks and honors cancellation", () => {
  const controller = new AbortController(), reason = new Error("cancel watermark layout");
  const watermark = new PdfWatermark("AVATAR To ".repeat(100), controller.signal);
  let chunks = 0;
  for (const chunk of watermark.content(612, 792)) {
    assert.ok(encoder.encode(chunk).length <= 8192);
    chunks++;
  }
  assert.ok(chunks > 3);
  const content = watermark.content(612, 792);
  content.next(); content.next();
  controller.abort(reason);
  assert.throws(() => content.next(), error => error === reason);
});
