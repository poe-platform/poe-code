import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-story-set/pdf.json" with {type: "json"};

// Actual Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Fresh converter repeats confirmed that
// reassignment gives Ada/Grace on page one, then Grace/Grace on page two.
// Plain controls retain every recorded DOCX member byte; only ZIP compression changed.
// Per-glyph origins distinguish completed fields from equal-format literal text.
for (const reference of references) it(`evaluates recorded repeated story SET/REF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-set/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, reference.pages.length);
    for (const [pageIndex, expected] of reference.pages.entries()) {
      const lines = new Map<number, {text: string; x: number; y: number; positions: number[]}>();
      for (const glyph of pdf.getPage(pageIndex).evaluateDisplayList().glyphs) {
        const y = 792 - glyph.baselineY;
        const line = lines.get(y) ?? {text: "", x: glyph.matrix[4], y, positions: []};
        line.text += glyph.unicode; line.positions.push(glyph.matrix[4]); lines.set(y, line);
        assert.equal(glyph.fontName, "LiberationSans"); assert.equal(glyph.fontSize, 12);
      }
      const actual = [...lines.values()].sort((a, b) => a.y - b.y);
      assert.deepEqual(actual.map(line => line.text), expected.map(line => line.text));
      for (const [index, line] of actual.entries()) {
        assert.ok(Math.abs(line.x - expected[index]!.x) < 0.0001, JSON.stringify(line));
        for (const [glyphIndex, x] of line.positions.entries())
          assert.ok(Math.abs(x - expected[index]!.positions[glyphIndex]!) < 0.0001,
            `${reference.name} page ${pageIndex + 1} ${line.text} glyph ${glyphIndex}: x=${x}, expected ${expected[index]!.positions[glyphIndex]}`);
        assert.ok(Math.abs(line.y - expected[index]!.y) < 0.0001, JSON.stringify(line));
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, complex: boolean, style = "") {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("Old cache", style)}<w:r><w:rPr>${style}</w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${run("Old cache", style)}</w:fldSimple>`;
}
function source(story: string, section = "", pages = 3) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${Array.from({length: pages}, (_, index) => `<w:p>${index ? '<w:r><w:br w:type="page"/></w:r>' : ""}${run("Body")}</w:p>`).join("")}<w:sectPr><w:headerReference w:type="default" r:id="story"/>${section}</w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="story.xml"/></Relationships>'),
    "word/story.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`)
  });
}
for (const complex of [false, true]) it(`keeps empty and styled story references ordered through table layout (${complex})`, async () => {
  const style = '<w:i/><w:color w:val="0000FF"/>';
  const story = '<w:p>' + field('SET Customer "Ada"', complex) + run("Before ", "<w:b/>") + field("REF Customer", complex, style) + run(" After|") + '</w:p>'
    + '<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="8000" w:type="dxa"/></w:tcPr><w:p>'
    + field('SET Other "Other"', complex) + field("REF Customer", complex) + run("|") + field('SET Customer "Grace"', complex) + field("REF Customer", complex)
    + '</w:p></w:tc></w:tr></w:tbl><w:p>' + field('SET Other ""', complex) + field("REF Other", complex) + '</w:p>';
  const files = new Map([["/source.docx", source(story, '<w:pgNumType w:start="9"/>')]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 3);
  for (let index = 0; index < pdf.pageCount; index++) {
    const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(text, index ? "Before Grace After|Grace|GraceBody" : "Before Ada After|Ada|GraceBody");
    for (const glyph of glyphs.slice(7, 7 + (index ? 5 : 3))) {assert.ok(glyph.fontName.includes("Italic")); assert.deepEqual(glyph.color, {r: 0, g: 0, b: 1});}
  }
});

it("does not bind bookmark, missing or unsupported story references and preserves the destination", async () => {
  for (const instruction of ['REF Bookmark', 'REF customer', 'REF Missing', 'REF Customer \\h', 'REF Customer extra', 'REF Customer'.padEnd(257)]) {
    const input = source('<w:p><w:bookmarkStart w:id="0" w:name="Bookmark"/>' + run("Bookmark text") + '<w:bookmarkEnd w:id="0"/>' + field('SET Customer "Ada"', false) + field(instruction, false) + '</w:p>');
    const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.pdf"), saved);
    assert.deepEqual(files.get("/source.docx"), input);
  }
});

it("bounds growth from the final assignment before publishing repeated stories", async () => {
  const input = source('<w:p>' + field('SET Customer "A"', false) + Array.from({length: 60}, () => field("REF Customer", false)).join("") + field(`SET Customer "${"Wide ".repeat(40)}"`, false) + '</w:p>');
  const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("does not fit"), result.stderr);
  assert.deepEqual(files.get("/source.pdf"), saved);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story reference PDF atomic and bounded (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source('<w:p>' + field('SET Customer "Ada Lovelace"', true) + field("REF Customer", true) + '</w:p>');
  const saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes) === "Ada Lovelace") {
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
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
