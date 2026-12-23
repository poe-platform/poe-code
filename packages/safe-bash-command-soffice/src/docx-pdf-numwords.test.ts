import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numwords/${name}.docx`, import.meta.url)));
const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const field = (complex: boolean, cache = run("77"), instruction = "NUMWORDS") => complex
  ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
  : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
const text = (bytes: Uint8Array) => {
  const pdf = PdfDocument.load(bytes);
  return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText()).join("\n").trim();
};
async function convert(input: Uint8Array, sync = false) {
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  return files.get("/input.pdf")!;
}

// Recorded direct @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten:
// simple/complex NUMWORDS and qualified Words=123 metadata all paint Count: 5.
for (const name of ["numwords-simple", "numwords-complex", "numwords-qualified-metadata"])
it(`recalculates recorded NUMWORDS through the public command (${name})`, async () => {
  const input = fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.equal(text(await readFuseFile(fs, "/output/input.pdf")), "One two three.\nCount: 5");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});
for (const sync of [false, true]) {
  it(`recalculates the SDK NUMWORDS result (${sync ? "sync" : "async"})`, async () => {
    assert.equal(text(await convert(fixture("numwords-complex"), sync)), "One two three.\nCount: 5");
  });
  for (const complex of [false, true]) it(`counts actual content and independent empty/split fields (${sync}, ${complex})`, async () => {
    const input = document(`<w:p>${run("One two three.")}</w:p><w:p>${run("Four five.")}</w:p><w:p>${run("Count: ")}${field(complex, run("stale cached ") + run("words"))}${run(" ")}${field(complex, "")}${run(" After")}</w:p>`);
    assert.equal(text(await convert(input, sync)), "One two three.\nFour five.\nCount: 9 9 After");
  });
  it(`preserves PAGE, NUMPAGES and opaque fields (${sync})`, async () => {
    const input = document(`<w:p>${field(false, run("77"), "PAGE")}${run(" ")}${field(true, run("77"), "NUMPAGES")}${run(" ")}${field(false)}${run(" ")}${field(true, run("77"), "NUMWORDS EXTRA")}${run(" ")}${field(false, run("77"), "NUMWORDS \\* ROMAN")}${run(" ")}${field(true, run("77"), "NUMCHARS EXTRA")}</w:p>`);
    assert.equal(text(await convert(input, sync)), "1 1 6 77 77 77");
  });
}

for (const sync of [false, true]) it(`measures final multi-digit text with its surrounding style (${sync})`, async () => {
  const styled = (value: string) => `<w:r><w:rPr><w:b/><w:color w:val="0066CC"/><w:sz w:val="28"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr><w:t>${value}</w:t></w:r>`;
  const prefix = `<w:p>${run("one ".repeat(20))}</w:p><w:p>${run("Count: ")}`;
  const suffix = `${run(" after")}</w:p>`;
  const actual = await convert(document(prefix + field(false, styled("77")) + suffix), sync);
  const expected = await convert(document(prefix + styled("23") + suffix), sync);
  const glyphs = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.map(glyph =>
    ({text: glyph.unicode, matrix: glyph.matrix, size: glyph.fontSize, font: glyph.fontName, color: glyph.color}));
  assert.deepEqual(glyphs(actual), glyphs(expected));
});

it("counts streamed Unicode text across runs and table cells within bounded storage", async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {retainDocxText} = await import("./retained-docx-text.js");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, context = {fs, cwd: "/", env: {}, signal};
  const storage = new PagedStorage(context, 1);
  const input = document(`<w:p>${run("a".repeat(16383) + "é")}${run("suffix")}</w:p><w:tbl><w:tr><w:tc><w:p>${run("two three")}</w:p></w:tc></w:tr></w:tbl><w:p>${field(false)}</w:p>`);
  try {
    const source = {position: storage.allocate(0), size: input.length};
    for (let offset = 0; offset < input.length; offset += 16384) await storage.append(input.subarray(offset, offset + 16384));
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainDocxText(storage, source, context, "\n", undefined, blocks, "inline", undefined, 0, true);
    const snapshot = blocks.snapshot();
    let result = "";
    for await (const bytes of blocks.streamBlock(snapshot, snapshot.count - 1)) {assert.ok(bytes.length <= 16384); result += decode(bytes);}
    assert.equal(result, "4");
  } finally {await storage.close(); await fs.destroy();}
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps NUMWORDS PDF output atomic and releases storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(`<w:p>${run("One two three.")}</w:p><w:p>${run("Count: ")}${field(true)}</w:p>`);
  const saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes) === "5") {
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
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.pdf", saved);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
