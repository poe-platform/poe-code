import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync, runSofficeCli, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-short-picture.docx", import.meta.url))));
const encode = (value: string) => new TextEncoder().encode(value);
const pixels = decodePngImage(parts.get("word/media/image.png")!).data;
const spacing = '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>';
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const paragraph = (content: string, properties = spacing) => `<w:p><w:pPr>${properties}</w:pPr>${content}</w:p>`;
function anchor(x = 120, height = 72) {
  return `<w:r><w:drawing><wp:anchor distL="0" distR="0" simplePos="0" behindDoc="0"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${x * 12700}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>2286000</wp:posOffset></wp:positionV><wp:extent cx="1828800" cy="${height * 12700}"/><wp:wrapNone/><a:graphic><a:graphicData><a:blip r:embed="image"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
}
function fixture(size: number, body: string, pageHeight?: number) {
  return createStoredZipArchive({...Object.fromEntries(parts),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph(text("Before"))}${body}${paragraph(text("After"))}${pageHeight ? `<w:sectPr><w:pgSz w:w="12240" w:h="${pageHeight * 20}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr>` : ""}</w:body></w:document>`)
  });
}
const close = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) <= 0.1, `${label}: ${actual} vs ${expected}`);
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
  } finally {await fs.destroy();}
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0.
// All controls use the same Arial defaults and zero paragraph margins. Two floats
// in one paragraph reserve one line; two owning paragraphs reserve two lines.
for (const route of ["command", "sync"] as const) for (const [size, before, after, twoParagraphs] of [
  [8, 79.5, 97.9, 107.1], [12, 83.25, 110.85, 124.65], [24, 94.55, 149.75, 177.35]
] as const) for (const [name, body, count, baseline, content] of [
  ["anchor", paragraph(anchor()), 1, after, "BeforeAfter"],
  ["blank", paragraph(""), 0, after, "BeforeAfter"],
  ["two same paragraph", paragraph(anchor() + anchor(300)), 2, after, "BeforeAfter"],
  ["two paragraphs", paragraph(anchor()) + paragraph(anchor(300)), 2, twoParagraphs, "BeforeAfter"],
  ["nonempty", paragraph(anchor() + text("Inside")), 1, after, "BeforeInsideAfter"]
] as const) it(`retains the owning paragraph line: ${name}, Arial ${size} (${route})`, async () => {
  const pdf = await convert(fixture(size, body), route), page = pdf.getPage(0), {glyphs, images} = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(g => g.unicode).join(""), content);
  close(page.height - glyphs[0]!.baselineY, before, "Before baseline");
  close(page.height - glyphs.find(g => g.unicode === "A")!.baselineY, baseline, "After baseline");
  if (name === "nonempty") close(page.height - glyphs[6]!.baselineY, (before + after) / 2, "Inside baseline");
  assert.equal(images.length, count);
  for (const [index, image] of images.entries()) {
    assert.deepEqual(image.matrix, [144, 0, 0, 72, index ? 300 : 120, page.height - 252]);
    assert.deepEqual(image.decodedRgba, pixels);
  }
});

for (const route of ["async", "file"] as const) it(`retains the empty anchor paragraph through ${route}`, async () => {
  const page = (await convert(fixture(12, paragraph(anchor())), route)).getPage(0);
  close(page.height - page.evaluateDisplayList().glyphs[6]!.baselineY, 110.85, "After baseline");
});

// Derived controls compare against the existing drawing-free paragraph layout;
// these are not additional recorded WASM measurements.
for (const route of ["command", "sync"] as const) for (const properties of [
  spacing, '<w:spacing w:before="140" w:after="200" w:line="480" w:lineRule="auto"/>',
  '<w:contextualSpacing/><w:spacing w:before="140" w:after="200" w:line="240" w:lineRule="auto"/>',
  '<w:spacing w:before="140" w:after="200" w:line="120" w:lineRule="exact"/>',
  '<w:spacing w:before="140" w:after="200" w:line="400" w:lineRule="atLeast"/>'
]) it(`keeps anchor-only paragraph spacing (${route}, ${properties})`, async () => {
  const blank = (await convert(fixture(12, paragraph("", properties)), route)).getPage(0).evaluateDisplayList();
  for (const height of [2, 72]) {
    const display = (await convert(fixture(12, paragraph(anchor(120, height) + anchor(300, height), properties)), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(display.glyphs, blank.glyphs);
    assert.equal(display.images.length, 2);
    for (const image of display.images) assert.equal(image.matrix[3], height);
  }
});

for (const route of ["command", "sync"] as const) it(`distinguishes a blank paragraph from no gap (${route})`, async () => {
  const blank = (await convert(fixture(12, paragraph("")), route)).getPage(0).evaluateDisplayList();
  const noGap = (await convert(fixture(12, ""), route)).getPage(0).evaluateDisplayList();
  close(noGap.glyphs[6]!.baselineY - blank.glyphs[6]!.baselineY, 13.8, "one empty line");
});

for (const route of ["command", "sync"] as const) for (const [height, anchorPage] of [[175, 0], [160, 1]] as const)
it(`keeps both floats on the owning line page at height ${height} (${route})`, async () => {
  const blank = await convert(fixture(12, paragraph(""), height), route);
  const anchored = await convert(fixture(12, paragraph(anchor() + anchor(300)), height), route);
  assert.equal(anchored.pageCount, blank.pageCount);
  assert.ok(blank.pageCount > 1);
  for (let index = 0; index < blank.pageCount; index++) {
    const page = anchored.getPage(index), display = page.evaluateDisplayList();
    assert.deepEqual(display.glyphs, blank.getPage(index).evaluateDisplayList().glyphs);
    assert.equal(display.images.length, index === anchorPage ? 2 : 0, `page ${index} of ${blank.pageCount}`);
    for (const image of display.images) close(image.matrix[5], page.height - 252, "page-relative picture position");
  }
});

for (const mode of ["success", "input limit", "output limit", "cancel layout", "cancel publication"] as const)
it(`keeps anchor paragraph storage bounded and publication atomic on ${mode}`, async t => {
  const input = fixture(12, paragraph(anchor() + anchor(300)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel anchor paragraph");
  const saved = encode("existing PDF"), scratch = new Set<unknown>();
  let reached = false, opened = 0;
  const font = RetainedOfficeBlocks.prototype.paragraphFont;
  t.mock.method(RetainedOfficeBlocks.prototype, "paragraphFont", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof font>) {
    const result = await font.apply(this, args);
    if (args[1] === 1) {
      reached = true;
      if (mode === "cancel layout") controller.abort(reason);
    }
    return result;
  });
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, offset: number, length: number) {
    assert.ok(length <= 16384, `bounded read: ${length}`);
    return read.call(this, offset, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, offset: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `bounded write: ${bytes.length}`);
    await this.prepare();
    return write.call(this, offset, bytes);
  });
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {
      filesystem: {...fs,
        async createAnonymous(...args) {const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;},
        async release(...args) {scratch.delete(args[1]); return fs.release(...args);},
        async publish(...args) {if (mode === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
      }, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 1} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (mode === "success") assert.equal((await pending).exitCode, 0);
    else await assert.rejects(pending, error => mode.startsWith("cancel") ? error === reason : error instanceof RangeError);
    if (mode !== "input limit") {assert.ok(reached, "laid out the owning paragraph"); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0, "released caller-owned temporary storage");
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    if (mode !== "success") assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
  } finally {await fs.destroy();}
});

for (const route of ["command", "sync"] as const)
it(`keeps contextual spacing when the surrounding paragraphs use another style (${route})`, async () => {
  const displays = [];
  for (const content of ["", anchor() + anchor(300)]) {
    const entries = readZipArchiveEntries(fixture(12, paragraph(content, '<w:pStyle w:val="Other"/><w:contextualSpacing/><w:spacing w:before="140" w:after="200" w:line="240" w:lineRule="auto"/>')));
    const styles = new TextDecoder().decode(entries.get("word/styles.xml"));
    entries.set("word/styles.xml", encode(styles.replace("</w:styles>", '<w:style w:type="paragraph" w:styleId="Other"><w:name w:val="Other"/></w:style></w:styles>')));
    const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    displays.push(pdf.getPage(0).evaluateDisplayList().glyphs);
  }
  assert.deepEqual(displays[1], displays[0]);
});
