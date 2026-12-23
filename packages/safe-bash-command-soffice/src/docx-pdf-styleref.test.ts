import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-styleref/${name}.docx`, import.meta.url)));
const text = (bytes: Uint8Array) => {
  const pdf = PdfDocument.load(bytes);
  return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim());
};
// Recorded direct @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
const cases: [string, string[]][] = [
  ["styleref-fields-body-simple-two-headings", ["Overview\nChapter: Overview", "Details\nChapter: Details"]],
  ["styleref-fields-body-complex-two-headings", ["Overview\nChapter: Overview", "Details\nChapter: Details"]],
  ["styleref-fields-body-complex-carry-heading", ["Overview\nChapter: Overview", "Ordinary paragraph\nChapter: Overview"]],
  ["styleref-fields-body-simple-missing-heading", ["Ordinary paragraph\nChapter: Error: Reference source not found", "Ordinary paragraph\nChapter: Error: Reference source not found"]],
  ...["simple", "complex"].flatMap((kind): [string, string[]][] => [
    [`styleref-custom-body-${kind}`, ["Overview\nDistractor heading\nChapter: Overview", "Details\nDistractor heading\nChapter: Details"]],
    [`styleref-before-${kind}`, ["Chapter: Overview\nOverview", "Details\nChapter: Details"]]
  ])
];
for (const [name, expected] of cases) it(`resolves body STYLEREF through the public command (${name})`, async () => {
  const input = fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(text(await readFuseFile(fs, "/output/input.pdf")), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});
for (const sync of [false, true]) it(`resolves named-style fields through the ${sync ? "sync" : "async"} SDK`, async () => {
  const input = fixture("styleref-custom-body-complex"), original = input.slice(), files = new Map([["/input.docx", input]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(text(files.get("/input.pdf")!), cases[6]![1]);
  assert.deepEqual(files.get("/input.docx"), original);
});

const encode = (value: string) => new TextEncoder().encode(value);
const run = (text: string, properties = "") => `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (complex: boolean, cache: string, instruction = 'STYLEREF &quot;Section Title&quot;') => complex
  ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
  : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
const document = (body: string) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="6000" w:h="12000"/><w:pgMar w:top="720" w:bottom="720" w:left="720" w:right="720"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Target"><w:name w:val="Section Title"/></w:style></w:styles>')
});
const heading = (value: string) => `<w:p><w:pPr><w:pStyle w:val="Target"/></w:pPr>${run(value)}</w:p>`;
async function convert(input: Uint8Array, sync = false) {
  const files = new Map([["/input.docx", input]]), args = ["--convert-to", "pdf", "/input.docx"];
  const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/input.pdf")!;
}
for (const sync of [false, true]) for (const complex of [false, true]) {
  it(`measures expanded styled text before wrapping (${sync}, ${complex})`, async () => {
    const value = "Overview with a sufficiently long chapter title to wrap onto another line";
    const properties = '<w:b/><w:i/><w:color w:val="0066CC"/><w:sz w:val="28"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>';
    const prefix = heading(value) + `<w:p>${run("Chapter: ")}`, suffix = `${run(" after")}</w:p>`;
    const actual = await convert(document(prefix + field(complex, run("stale", properties) + run(" cache")) + suffix), sync);
    const expected = await convert(document(prefix + run(value, properties) + suffix), sync);
    const glyphs = (bytes: Uint8Array) => {
      const pdf = PdfDocument.load(bytes);
      return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs.map(glyph =>
        ({text: glyph.unicode, matrix: glyph.matrix, size: glyph.fontSize, font: glyph.fontName, color: glyph.color})));
    };
    assert.deepEqual(glyphs(actual), glyphs(expected));
  });
  it(`resolves independent empty fields and leaves unsupported fields cached (${sync}, ${complex})`, async () => {
    const input = document(heading("Overview") + `<w:p>${field(complex, "")}${run(" / ")}${field(complex, run("stale"))}${run(" / ")}${field(complex, run("opaque"), "STYLEREF 1")}${run(" / ")}${field(complex, run("opaque"), 'STYLEREF &quot;Section Title&quot; \\n')}${run(" / ")}${field(complex, run("99"), "PAGE")}</w:p>`);
    assert.deepEqual(text(await convert(input, sync)), ["Overview\nOverview / Overview / opaque / opaque / 1"]);
  });
}

it("retains long style-reference values within paged storage", async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {retainDocxText} = await import("./retained-docx-text.js");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, context = {fs, cwd: "/", env: {}, signal};
  const storage = new PagedStorage(context, 1), value = "é".repeat(10000);
  const input = document(heading(value) + `<w:p>${field(true, run("stale"))}</w:p>`);
  try {
    const source = {position: storage.allocate(0), size: input.length};
    for (let offset = 0; offset < input.length; offset += 16384) await storage.append(input.subarray(offset, offset + 16384));
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainDocxText(storage, source, context, "\n", undefined, blocks, "inline", undefined, 0, true);
    const snapshot = blocks.snapshot(); let result = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(snapshot, snapshot.count - 1)) {assert.ok(bytes.length <= 16384); result += decoder.decode(bytes, {stream: true});}
    assert.equal(result + decoder.decode(), value);
  } finally {await storage.close(); await fs.destroy();}
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps STYLEREF PDF output atomic and releases storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(heading("Overview") + `<w:p>${run("Chapter: ")}${field(true, run("stale"))}</w:p>`);
  const saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes) === "Overview") {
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
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
