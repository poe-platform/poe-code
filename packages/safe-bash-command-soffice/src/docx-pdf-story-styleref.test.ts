import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-story-styleref/expected.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-styleref/${name}.docx`, import.meta.url)));

// Recorded direct @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten:
// page 1 selects Overview, page 2 selects Details (or carries Overview).
for (const reference of references) it(`resolves PDF story STYLEREF on each physical page: ${reference.name}`, async () => {
  const input = fixture(reference.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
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
    assert.equal(pdf.pageCount, 2);
    for (const [page, heading] of ["Overview", reference.name.includes("carry") ? "Overview" : "Details"].entries()) {
      const content = pdf.getPage(page).extractText();
      assert.ok(content.includes(`Chapter: ${heading}`), content);
      assert.equal(content.includes("Old chapter"), false);
      assert.equal(content.includes("Chapter: Distractor"), false);
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      const chapter = glyphs.find(glyph => glyph.unicode === "C")!;
      assert.ok(reference.story === "header" ? chapter.matrix[5]! > 720 : chapter.matrix[5]! < 72);
    }
  } finally {await fs.destroy();}
});

const encode = (value: string) => new TextEncoder().encode(value);
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
const paragraph = (value: string, style = "", page = false) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${page ? "<w:pageBreakBefore/>" : ""}</w:pPr>${run(value)}</w:p>`;
const properties = '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/><w:b/><w:i/><w:color w:val="123456"/><w:u w:val="single"/>';
function source(body: string, story: string, kind = "header") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720"/><w:pgNumType w:start="7"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Target"><w:name w:val="Section Title"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}><w:p>${story}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}
function field(complex: boolean, instruction = 'STYLEREF &quot;Section Title&quot;') {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("Old chapter", "<w:b/>")}<w:r><w:rPr>${properties}</w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${run("Old chapter", properties)}</w:fldSimple>`;
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return PdfDocument.load(files.get("/source.pdf")!);
}
const storyText = (pdf: PdfDocument) => Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).extractText().split("\n").find(line => line.startsWith("Chapter:")));

for (const complex of [false, true]) it(`preserves PDF field paint and neighboring PAGE fields (${complex})`, async () => {
  const body = paragraph("Overview", "Target") + paragraph("Distractor", "Heading1");
  const suffix = run(" / ") + '<w:fldSimple w:instr="PAGE">' + run("99") + '</w:fldSimple>';
  const actual = await convert(source(body, run("Chapter: ") + field(complex) + suffix));
  const expected = await convert(source(body, run("Chapter: ") + run("Overview", properties) + suffix));
  const paint = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList();
  assert.deepEqual(paint(actual), paint(expected));
  assert.deepEqual(storyText(actual), ["Chapter: Overview / 7"]);
});

it("selects the first match on a page, the last preceding match on an empty page, then the first following match", async () => {
  const body = paragraph("Before") + paragraph("Overview", "Target", true) + paragraph("Later", "Target") + paragraph("No heading", "", true);
  const pdf = await convert(source(body, run("Chapter: ") + field(false)));
  assert.deepEqual(storyText(pdf), ["Chapter: Overview", "Chapter: Overview", "Chapter: Later"]);
});

it("reports a missing named style without using an unrelated heading or the cache", async () => {
  const pdf = await convert(source(paragraph("Distractor", "Heading1"), run("Chapter: ") + field(false)));
  assert.deepEqual(storyText(pdf), ["Chapter: Error: Reference source not found"]);
});

it("uses natural physical page breaks for running headings", async () => {
  const body = paragraph("Overview", "Target") + Array.from({length: 75}, (_, index) => paragraph(`Body ${index}`)).join("") + paragraph("Details", "Target");
  const pdf = await convert(source(body, run("Chapter: ") + field(false)));
  assert.ok(pdf.pageCount >= 2);
  const headings = storyText(pdf);
  assert.equal(headings[0], "Chapter: Overview");
  assert.equal(headings.at(-1), "Chapter: Details");
  assert.ok(headings.slice(1, -1).every(value => value === "Chapter: Overview"));
});

it("repaginates body text when a page's expanded running heading grows", async () => {
  const body = paragraph("Overview", "Target") + paragraph("First body") + paragraph("Details ".repeat(50), "Target", true) + paragraph("Last body");
  const pdf = await convert(source(body, run("Chapter: ") + field(false)));
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < pdf.pageCount; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    const header = glyphs.filter(glyph => glyph.fontSize === 14);
    const body = glyphs.filter(glyph => glyph.fontSize !== 14 && glyph.matrix[5]! < 730);
    assert.ok(header.length > 0 && body.length > 0);
    const bottom = Math.min(...header.map(glyph => glyph.matrix[5]!)), top = Math.max(...body.map(glyph => glyph.matrix[5]!));
    assert.ok(bottom > top, `page ${page + 1}: header bottom ${bottom}, body top ${top}`);
  }
});

it("bounds expanded style references before retaining oversized story text", async () => {
  const input = source(paragraph("Heading ".repeat(2000), "Target"), field(false));
  const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit"), result.stderr);
  assert.deepEqual(files.get("/source.pdf"), saved);
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps PDF style references atomic and releases scratch storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("footer-complex-two-headings"), saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes) === "1:Heading 1") {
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", saved);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});

for (const route of ["map", "file"] as const) it(`resolves PDF story STYLEREF through the ${route} SDK`, async () => {
  const input = fixture("custom-footer-complex"), args = ["--convert-to", "pdf", "/source.docx"];
  const files = new Map([["/source.docx", input]]), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = route === "map" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    const pdf = PdfDocument.load(route === "map" ? files.get("/source.pdf")! : await readFuseFile(fs, "/source.pdf"));
    assert.deepEqual([0, 1].map(page => pdf.getPage(page).extractText().split("\n").find(line => line.startsWith("Chapter:"))), ["Chapter: Overview", "Chapter: Details"]);
    assert.deepEqual(route === "map" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});
