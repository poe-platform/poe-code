import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-sequence-field/pdf.json" with {type: "json"};
import restarts from "./fixtures/docx-odt-sequence-restart/pdf.json" with {type: "json"};
import repeats from "./fixtures/docx-odt-sequence-repeat/pdf.json" with {type: "json"};
import formats from "./fixtures/docx-odt-sequence-format/pdf.json" with {type: "json"};
import mergeformats from "./fixtures/docx-sequence-mergeformat/pdf.json" with {type: "json"};
import arabic from "./fixtures/docx-sequence-arabic/pdf.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: PDF evaluates independent named SEQ
// fields (explicit ARABIC increment/restart/repeat controls) while TXT retains their stale presentation.
// ROMAN/roman/ALPHABETIC on one Figure counter renders I/ii/C. Explanatory
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: FIELD_SEQ in
// DomainMapper_Impl.cxx and SwSetExpField::SetValue in expfld.cxx. No live oracle in tests.
// Arabic and arabic recordings use this same build: PDF evaluates 1/1/2;
// ODT keeps named formulas and caches; RTF normalizes the switch to ARABIC.
// MERGEFORMAT recordings use the same WASM build: the first numeric switch wins.
// MERGEFORMAT before ROMAN defaults to Arabic; ROMAN before MERGEFORMAT stays I.
// Explanatory DomainMapper_Impl.cxx 5221–5295 and 8197–8248 at d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1
// is source context, not exact-build attestation. No live oracle is invoked.
for (const reference of [...references, ...arabic, ...mergeformats, ...[...restarts, ...repeats, ...formats].filter(reference => reference.story === "body")]) it(`evaluates independent named SEQ fields for PDF only: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${arabic.some(item => item.name === reference.name) ? "docx-sequence-arabic" : mergeformats.some(item => item.name === reference.name) ? "docx-sequence-mergeformat" : reference.name.startsWith("roman-") ? "docx-odt-sequence-format" : reference.name.startsWith("repeat-") ? "docx-odt-sequence-repeat" : reference.name.startsWith("restart-") ? "docx-odt-sequence-restart" : "docx-odt-sequence-field"}/${reference.name}.docx`, import.meta.url)));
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
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, reference.pages.length);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), reference.pages);
    for (const [index, origins] of reference.origins.entries()) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      const starts = glyphs.filter(glyph => glyph.unicode === (index ? "B" : "C") && Math.abs(glyph.matrix[4] - 90.1) < 0.051);
      assert.equal(starts.length, origins.length);
      for (const [line, origin] of origins.entries()) {
        assert.ok(Math.abs(starts[line]!.matrix[4] - origin[0]!) < 0.051);
        assert.ok(Math.abs(page.height - starts[line]!.baselineY - origin[1]!) < 0.051);
      }
      const endPositions = formats.find(format => format.name === reference.name)?.ends[index];
      if (endPositions) {
        const ends = glyphs.filter(glyph => glyph.unicode === "E");
        assert.equal(ends.length, endPositions.length);
        for (const [line, x] of endPositions.entries()) assert.ok(Math.abs(ends[line]!.matrix[4] - x) < 0.051);
      }
      assert.ok(glyphs.every(glyph => glyph.fontSize === 12));
    }
    const files = new Map([["/source.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.equal(decode(files.get("/source.txt")), "Caption 1: 77 End.\nCaption 2: 88 End.\nCaption 3: 99 End.\nBody page two.\n");
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string, section = "") {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}${section}</w:body></w:document>`)});
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return PdfDocument.load(files.get("/source.pdf")!);
}
for (const complex of [false, true]) it(`replaces split caches once before wrapping and preserves formatting (${complex})`, async () => {
  const caption = (name: string, cache: string) => field(`SEQ ${name} \\* ARABIC`, run(cache, "<w:b/>") + run(" stale", "<w:i/>"), complex);
  const body = run("Before ") + caption("Figure \\r 9", "77") + caption("Figure \\c", "88") + caption("Table", "88") + caption("Figure", "99") + run(" After", "<w:i/>");
  const expected = run("Before ") + run("99110", "<w:b/>") + run(" After", "<w:i/>");
  const section = '<w:sectPr><w:pgSz w:w="2400" w:h="6000"/><w:pgMar w:left="200" w:right="200" w:top="200" w:bottom="200"/></w:sectPr>';
  const actual = (await convert(document(`<w:p>${body}</w:p>`, section))).getPage(0);
  const control = (await convert(document(`<w:p>${expected}</w:p>`, section))).getPage(0);
  assert.equal(actual.extractText().trim(), "Before 99110 After");
  const painted = (page: typeof actual) => page.evaluateDisplayList().glyphs.map(({unicode, fontName, fontSize, bbox, matrix, color}) => ({unicode, fontName, fontSize, bbox: bbox.map(value => Number(value.toFixed(6))), matrix: matrix.map(value => Number(value.toFixed(6))), color}));
  assert.deepEqual(painted(actual), painted(control));
});

it("counts fields in source order across table measurements and body paragraphs", async () => {
  const caption = (restart = "") => field(`SEQ Figure ${restart} \\* ARABIC`, run("77"), false);
  const cell = (properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr><w:p>${caption()}</w:p></w:tc>`;
  const body = `<w:p>${caption("\\r 7")}</w:p><w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell('<w:hMerge w:val="restart"/>')}${cell('<w:hMerge/>')}</w:tr><w:tr>${cell()}${cell()}</w:tr></w:tbl><w:p>${caption()}</w:p>`;
  const pdf = await convert(document(body));
  assert.equal(pdf.getPage(0).extractText().split(/\s+/).join(""), "789101112");
});

it("retains many independent names and field occurrences across counter digit boundaries", async () => {
  const names = Array.from({length: 64}, (_, index) => `Caption_${index}`);
  const captions = [...names, ...names.map(name => `${name} \\c`), ...names, ...Array.from({length: 9}, () => names[0]!)];
  const pdf = await convert(document(`<w:p>${captions.map(name => field(`SEQ ${name} \\* ARABIC`, run("77"), false) + run(" ")).join("")}</w:p>`));
  const text = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText()).join(" ").trim().split(/\s+/);
  assert.deepEqual(text, [...names.map(() => "1"), ...names.map(() => "1"), ...names.map(() => "2"), ...Array.from({length: 9}, (_, index) => String(index + 3))]);
});

for (const complex of [false, true]) it(`keeps unsupported switches opaque without advancing the supported counter (${complex})`, async () => {
  const instructions = ['SEQ Figure \\* ARABIC', 'SEQ Figure \\r 7 \\* ARABIC', 'SEQ Figure \\c \\* ARABIC', 'SEQ Figure \\* Roman', 'SEQ Figure \\r 12 \\* ROMAN \\s 1', 'SEQ Figure \\* ARABIC'];
  const pdf = await convert(document(`<w:p>${instructions.map(instruction => field(instruction, run("Cache"), complex) + run(" ")).join("")}</w:p>`));
  assert.equal(pdf.getPage(0).extractText().trim(), "1 7 7 Cache Cache 8");
});

// Format changes alter only presentation, including repeats and explicit restarts.
for (const complex of [false, true]) it(`shares one counter across format case, repeats and restarts (${complex})`, async () => {
  const instructions = ['SEQ Figure \\r 7 \\* ROMAN', 'SEQ Figure \\c \\* roman', 'SEQ Figure \\* ALPHABETIC', 'SEQ Figure \\r 12 \\* roman', 'SEQ Figure \\* ALPHABETIC', 'SEQ Figure \\c \\* alphabetic', 'SEQ Figure \\* ARABIC'];
  const pdf = await convert(document(`<w:p>${instructions.map(instruction => field(instruction, run("77", "<w:b/>") + run(" stale"), complex) + run(" ")).join("")}</w:p>`));
  assert.equal(pdf.getPage(0).extractText().trim(), "VII vii H xii M m 14");
});

for (const fixture of ["docx-sequence-arabic/arabic-case-complex", "docx-sequence-nonpositive/negative-roman", "docx-odt-sequence-repeat/repeat-body-complex", "docx-odt-sequence-format/roman-body-complex", "docx-sequence-mergeformat/roman-before-merge"])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps sequence PDF output atomic and releases scratch storage (${fixture}, ${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.docx`, import.meta.url)));
  const saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes) === "Figure") {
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

it("rejects an unsafe sequence restart without replacing existing PDF output", async () => {
  const input = document(`<w:p>${field('SEQ Figure \\r 9007199254740992 \\* ARABIC', run("77"), false)}</w:p>`);
  const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX sequence value"), result.stderr);
  assert.deepEqual([...files], [["/source.docx", input], ["/source.pdf", saved]]);
});

it("bounds expanded Roman body labels without replacing existing output", async () => {
  const input = document(`<w:p>${field('SEQ Figure \\r 17000000 \\* ROMAN', run("77"), false)}</w:p>`);
  const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Roman list number exceeds supported range"), result.stderr);
  assert.deepEqual([...files], [["/source.docx", input], ["/source.pdf", saved]]);
});

for (const complex of [false, true]) it(`keeps MERGEFORMAT switch order and one counter across adjacent fields (${complex})`, async () => {
  const instructions = ['SEQ Figure \\* MERGEFORMAT', 'SEQ Table \\* ARABIC \\* MERGEFORMAT', 'SEQ Figure \\* MERGEFORMAT \\* ROMAN', 'SEQ Figure \\* ROMAN \\* MERGEFORMAT', 'SEQ Figure \\* ARABIC', 'SEQ Table \\* Arabic \\* MERGEFORMAT', 'SEQ Figure \\* MERGEFORMAT \\* arabic'];
  const body = instructions.map(instruction => field(instruction.padEnd(256), run("77") + run("88"), complex) + run(" ")).join("");
  const pdf = await convert(document(`<w:p>${body}</w:p>`));
  assert.equal(pdf.getPage(0).extractText().trim(), "1 1 2 III 4 2 5");
});
