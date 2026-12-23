import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-odt-numchars/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);

// Recorded direct Matbee LibreOffice WASM 2.7.2 PDF results: both encodings
// and the qualified Words=123/Characters=456 metadata control display 22.
for (const expected of reference.cases) it(`expands NUMCHARS in PDF from document content (${expected.name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numchars/${expected.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).extractText().trim(), "One two three.\nCount: 22");
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 4))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(4))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return PdfDocument.load(files.get("/source.pdf")!);
}

for (const complex of [false, true]) it(`updates SDK NUMCHARS when text changes, ignoring split caches (${complex})`, async () => {
  const input = document(`<w:p>${run("One two three.")}</w:p><w:p>${run("Count: ")}${field(" numchars ", run("7", "<w:b/>") + run("7", "<w:i/>"), complex)}</w:p><w:p>${run("Four five.", "<w:i/>")}</w:p>`);
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).extractText().trim(), "One two three.\nCount: 32\nFour five.");
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.ok(glyphs.find(glyph => glyph.unicode === "3")!.fontName?.includes("Bold"));
  assert.ok(glyphs.find(glyph => glyph.unicode === "F")!.fontName?.includes("Italic"));
  const control = await convert(document(`<w:p>${run("One two three.")}</w:p><w:p>${run("Count: ")}${run("32", "<w:b/>")}</w:p><w:p>${run("Four five.", "<w:i/>")}</w:p>`));
  const painted = (value: PdfDocument) => value.getPage(0).evaluateDisplayList().glyphs.map(({unicode, fontName, fontSize, matrix}) => ({unicode, fontName, fontSize, matrix: matrix.map(value => Number(value.toFixed(6)))}));
  assert.deepEqual(painted(pdf), painted(control));
});

for (const complex of [false, true]) it(`keeps distinct empty NUMCHARS and page fields (${complex})`, async () => {
  const input = document(`<w:p>${run("A ")}${field("NUMCHARS", run(""), complex)}${run(" B ")}${field("NUMCHARS", run("999"), complex)}${run(" C ")}${field("PAGE", run("77"), complex)}${run("/")}${field("NUMPAGES", run("77"), complex)}</w:p>`);
  const pdf = await convert(input);
  assert.equal(pdf.getPage(0).extractText().trim(), "A 13 B 13 C 1/1");
});

it("keeps unknown fields and unsupported switches opaque in PDF", async () => {
  const instructions = ["UNKNOWN", "NUMCHARS extra", "NUMCHARS \\* ROMAN", "NUMCHARS".padEnd(257), "NUMWORDS extra"];
  const pdf = await convert(document(`<w:p>${instructions.map(instruction => field(instruction, run("77"), false) + field(instruction, run("77"), true)).join("")}</w:p>`));
  assert.equal(pdf.getPage(0).extractText().trim(), "77".repeat(instructions.length * 2));
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps NUMCHARS PDF output atomic and releases scratch storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(`<w:p>${run("Count: ")}${field("NUMCHARS", run("77"), true)}</w:p>`);
  const saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes) === "8") {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.pdf", saved);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});

for (const complex of [false, true]) it(`counts Unicode and table paragraphs without retaining a large cache (${complex})`, async () => {
  const input = document(`<w:p>${run("é漢 ")}${field("NUMCHARS", run("7".repeat(17000)), complex)}</w:p><w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p>${run("Cell")}</w:p><w:p>${run("Next")}</w:p></w:tc></w:tr></w:tbl>`);
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).extractText().trim(), "é漢 12\nCell\nNext");
});

it("expands NUMCHARS through the synchronous SDK", () => {
  for (const name of ["simple", "complex"]) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numchars/${name}.docx`, import.meta.url)));
    const files = new Map([["/source.docx", input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.equal(PdfDocument.load(files.get("/source.pdf")!).getPage(0).extractText().trim(), "One two three.\nCount: 22");
  }
});

it("counts word and character fields from the same initial document state", async () => {
  const pdf = await convert(document(`<w:p>${run("One two ")}${field("NUMWORDS", run("77"), true)}${run(" ")}${field("NUMCHARS", run("999"), false)}</w:p>`));
  assert.equal(pdf.getPage(0).extractText().trim(), "One two 4 11");
});
