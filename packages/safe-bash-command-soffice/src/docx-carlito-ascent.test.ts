import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli} from "./index.js";
import {docxParagraphAscent, docxFontHeight} from "./docx-font-height.js";
import {docxEmbeddedFont} from "./docx-pdf-font.js";

const encode = (text: string) => new TextEncoder().encode(text);
const styles = {Regular: "", Bold: "<w:b/>", Italic: "<w:i/>", BoldItalic: "<w:b/><w:i/>"};
// Recorded @matbee/libreoffice-converter 2.7.2 WASM: three Ag paragraphs,
// explicit family/size, kern=0, single spacing, zero gaps and 54pt margins.
// Each row is [size, first baseline from page top, line pitch], identical in
// all four styles. Calibri resolves to Carlito; negative families stay fixed.
const recorded = {
  Carlito: [[8, 61.75, 9.75], [11, 64.7, 13.45], [12, 65.65, 14.65], [18, 71.5, 22], [24, 77.3, 29.3]],
  Arial: [[8, 61.5, 9.2], [11, 64.3, 12.65], [12, 65.25, 13.8], [18, 70.9, 20.7], [24, 76.55, 27.6]],
  "Times New Roman": [[8, 61.5, 9.2], [11, 64.25, 12.65], [12, 65.2, 13.8], [18, 70.8, 20.7], [24, 76.4, 27.6]]
} as const;
function source(family: string, size: number, style: keyof typeof styles) {
  const paragraph = `<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto" w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:kern w:val="0"/>${styles[style]}</w:rPr><w:t>Ag</w:t></w:r></w:p>`;
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph.repeat(3)}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"], original = input.slice();
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
function check(pdf: PdfDocument, size: number, first: number, pitch: number, family: string, style: keyof typeof styles) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.height, 792); assert.equal(page.width, 612);
  assert.equal(glyphs.map(g => g.unicode).join(""), "AgAgAg");
  const font = family === "Calibri" || family === "Carlito" ? `Carlito-${style}` : `${family === "Arial" ? "LiberationSans" : "LiberationSerif"}${style === "Regular" ? "" : `-${style}`}`;
  glyphs.forEach((glyph, index) => {
    assert.ok(Math.abs(792 - glyph.baselineY - first - Math.floor(index / 2) * pitch) < 0.001, `baseline ${index}: ${792 - glyph.baselineY}`);
    assert.equal(glyph.fontSize, size);
    assert.ok(glyph.fontName?.endsWith(font), glyph.fontName);
    if (index % 2 === 0) assert.equal(glyph.matrix[4], 54.1);
  });
}
for (const route of ["sync", "file"] as const)
for (const family of ["Calibri", "Carlito", "Arial", "Times New Roman"] as const)
for (const [size, first, pitch] of recorded[family === "Calibri" ? "Carlito" : family])
for (const style of Object.keys(styles) as (keyof typeof styles)[])
it(`matches recorded ${family} ${size}pt ${style} paragraph baselines and pitch (${route})`, async () => {
  check(await convert(source(family, size, style), route), size, first, pitch, family, style);
});
for (const route of ["async", "command"] as const)
it(`uses the same Carlito baseline through the ${route} wrapper`, async () => {
  check(await convert(source("Calibri", 12, "Regular"), route), 12, 65.65, 14.65, "Calibri", "Regular");
});
it("selects metrics from the resolved face even when the requested family differs", () => {
  const carlito = docxEmbeddedFont("Regular", "Carlito"), arial = docxEmbeddedFont("Regular", "Arial");
  assert.equal(docxParagraphAscent(12, false, false, undefined, carlito), 11.65);
  assert.equal(docxParagraphAscent(12, false, false, "Carlito", arial), 11.25);
  assert.equal(docxFontHeight(12, false, false, undefined, carlito), 14.65);
  assert.equal(docxFontHeight(12, false, false, "Carlito", arial), 13.8);
});
for (const failure of ["none", "input limit", "output limit", "storage", "cancel", "publication"] as const)
it(`keeps Carlito conversion bounded and atomic on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), error = new Error(failure);
  const input = source("Calibri", 12, "Regular"), previous = encode("existing PDF"), handles = new Set<unknown>();
  let reached = false, opened = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes("/MediaBox")) {
      reached = true;
      if (failure === "storage") throw error;
      if (failure === "cancel") controller.abort(error);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "publication") throw error; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 10} : failure === "output limit" ? {maxOutputBytes: 1000} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "none" || failure === "storage") assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    else await assert.rejects(operation, e => failure === "cancel" || failure === "publication" ? e === error : e instanceof RangeError);
    if (failure === "none") check(PdfDocument.load(await readFuseFile(backing, "/input.pdf")), 12, 65.65, 14.65, "Calibri", "Regular");
    else assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    if (failure !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
