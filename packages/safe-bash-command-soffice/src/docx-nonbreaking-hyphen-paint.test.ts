import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, dictGet, resolvePageFonts } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import reference from "./fixtures/docx-nonbreaking-hyphen/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Outlines/advances were extracted
// from the exact painted glyph IDs with fontTools (2048 units/em).
const source = await readFile(new URL("./fixtures/docx-soft-hyphen/body.docx", import.meta.url));
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(sample.xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf;
  } finally {await fs.destroy();}
}

function hyphen(pdf: PdfDocument) {
  const page = pdf.getPage(0), glyph = page.evaluateDisplayList().glyphs.find(g => g.unicode === "-" || g.unicode === "‑")!;
  assert.ok(glyph);
  const fonts = resolvePageFonts(pdf.cos, pdf.cos.resolveDict(dictGet(page.pageDict, "Resources")));
  const font = [...fonts.values()].find(font => font.embeddedTrueType?.getGlyphOutline(glyph.unicode.codePointAt(0)!).length)!;
  assert.ok(font);
  return {outline: font.embeddedTrueType!.getGlyphOutline(glyph.unicode.codePointAt(0)!), width: glyph.advanceWidth};
}

function checkGeometry(pdf: PdfDocument, sample: typeof reference[number]) {
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    const origin = expected[3] as number[];
    assert.equal(glyph.unicode, expected[0]);
    assert.equal(glyph.fontName.split("+").at(-1), expected[1]);
    assert.equal(glyph.fontSize, expected[2]);
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.0001);
  }
  const lines = new Map<number, string>();
  for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs)
    lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trim()), sample.lines);
}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of reference)
if (route === "sync" || route === "async" || sample.family === "Arial" && sample.face === "regular" && sample.layout === "narrow")
it(`paints Writer's body hyphen: ${sample.id} (${route})`, async () => {
  const input = fixture(sample), pdf = await convert(input, route);
  const actual = hyphen(pdf);
  assert.deepEqual(actual.outline, sample.outline);
  assert.ok(Math.abs(actual.width - sample.width) < 0.000001);
  checkGeometry(pdf, sample);
  const files = new Map([["/input.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "txt", "/input.docx"], files)).exitCode, 0);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")).trim(), sample.kind === "ascii" ? "Keep Alpha-Beta" : "Keep Alpha‑Beta");
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const route of ["sync", "async"] as const)
for (const sample of reference.filter(sample => sample.family === "Arial" && sample.face === "regular" && sample.kind !== "ascii"))
it(`positions split runs and UTF-8 chunks: ${sample.id} (${route})`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const properties = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr>';
  const split = `</w:t></w:r><w:r>${properties}<w:t>`;
  const xml = sample.xml.replace("Keep Alpha", [..."Keep Alpha"].join(split))
    .replace("Beta", split + [..."Beta"].join(split))
    .replace("&#8209;", split + "&#8209;")
    .replace("<w:noBreakHyphen/>", `</w:r><w:r>${properties}<w:noBreakHyphen/></w:r><w:r>${properties}`)
    .replaceAll("<w:t>", '<w:t xml:space="preserve">');
  checkGeometry(await convert(fixture({...sample, xml}), route), sample);
});

for (const kind of ["literal", "element"])
it(`preserves the logical ${kind} nonbreaking hyphen in editable exports`, async () => {
  const sample = reference.find(sample => sample.kind === kind)!;
  const input = fixture(sample), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const document = readZipArchiveEntries(files.get("/input.odt")!).get("content.xml");
  function text(node: XmlElement): string {
    if (node.localName === "s") return " ";
    return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  }
  assert.ok(text(parseXml(new TextDecoder().decode(document), {retainContent: true})).includes("Keep Alpha‑Beta"));
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`preserves nonbreaking hyphen source and output on ${failure}`, async t => {
  const sample = reference[3]!;
  const input = fixture(sample), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}},
      signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : {}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
