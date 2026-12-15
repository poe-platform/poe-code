import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-complex-default-size/wasm.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: 14 size failures, 51 controls,
// plus eight controls without paragraph properties. No reference tool runs here.
function source(row: typeof recorded[number]) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const defaults = row.defaults || row.inherited === "document"
    ? `<w:docDefaults><w:rPrDefault><w:rPr>${row.inherited === "document" ? '<w:szCs w:val="28"/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>` : "";
  const named = row.inherited === "paragraph" || row.inherited === "character"
    ? `<w:style w:type="${row.inherited}" w:styleId="CsSize"><w:name w:val="CsSize"/><w:rPr><w:szCs w:val="28"/></w:rPr></w:style>` : "";
  return createStoredZipArchive({
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'),
    "_rels/.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    ...(defaults || named ? {
      "word/styles.xml": encode(`<w:styles ${ns}>${defaults}${named}</w:styles>`),
      "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')
    } : {}),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${row.paragraph ? `<w:pPr>${row.inherited === "paragraph" ? '<w:pStyle w:val="CsSize"/>' : ""}<w:spacing w:line="240" w:lineRule="auto" w:before="0" w:after="0"/></w:pPr>` : ""}<w:r><w:rPr>${row.inherited === "character" ? '<w:rStyle w:val="CsSize"/>' : ""}<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/>${row.western === null ? "" : `<w:sz w:val="${row.western * 2}"/>`}${row.direct === null ? "" : `<w:szCs w:val="${row.direct * 2}"/>`}</w:rPr><w:t>${row.text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`)
  });
}
function check(bytes: Uint8Array, expected: typeof recorded[number]) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.length, 1);
  const glyph = glyphs[0]!;
  assert.equal(glyph.unicode, expected.text);
  assert.equal(glyph.fontSize, expected.size);
  assert.ok(glyph.fontName.endsWith(expected.font), glyph.fontName);
  // Buffered and retained shaping round the horizontal origin within two twips.
  assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.101, `x: ${glyph.matrix[4]}`);
  assert.ok(Math.abs(page.height - glyph.baselineY - expected.y) < 0.001, `baseline: ${page.height - glyph.baselineY}`);
  assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  assert.ok(glyph.outline);
}
async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const original = input.slice();
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return files.get("/input.pdf")!;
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
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}
for (const route of ["sync", "file"] as const) for (const row of recorded)
it(`resolves independent complex-script default size: ${row.name} (${route})`, async () => {
  check(await convert(source(row), route), row);
});
for (const route of ["async", "command"] as const) for (const defaults of [false, true])
it(`preserves the complex-script fallback through ${route}, defaults=${defaults}`, async () => {
  const row = recorded.find(row => !row.paragraph && row.defaults === defaults && row.direct === null)!;
  check(await convert(source(row), route), row);
});
for (const failure of ["none", "input limit", "output limit", "storage", "cancel", "publication"] as const)
it(`keeps complex-script defaults bounded and atomic on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), error = new Error(failure);
  const row = recorded.find(row => !row.paragraph && !row.defaults && row.direct === null)!;
  const input = source(row), previous = encode("existing PDF"), handles = new Set<unknown>();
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
    const operation = runSofficeFileCli(args, {
      filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 10} : failure === "output limit" ? {maxOutputBytes: 1000} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "none" || failure === "storage") assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    else await assert.rejects(operation, e => failure === "cancel" || failure === "publication" ? e === error : e instanceof RangeError);
    if (failure === "none") check(await readFuseFile(backing, "/input.pdf"), row);
    else assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    if (failure !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
