import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-ask-field/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
// Recorded actual Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0:
// all six body PDFs hide ASK and resolve REF to the saved Grace Hopper answer,
// including fields with an authored Ada Lovelace default. Reuse the exact input
// hashes already qualified for editable ODT; no live reference runtime in tests.
for (const reference of references) it(`evaluates recorded body ASK/REF in PDF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-ask-field/${reference.name}.docx`, import.meta.url)));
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
    assert.equal(pdf.pageCount, 2);
    const expected = ["Field 1:  End."];
    if (!reference.name.startsWith("hidden")) expected.push("Field 2: Grace Hopper End.");
    for (const [index, text] of [expected.join(""), "Body page two."].entries()) {
      const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(glyphs.map(g => g.unicode).join(""), text);
      assert.ok(glyphs.every(g => g.fontName === "LiberationSans" && g.fontSize === 12));
    }
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
async function convert(body: string) {
  const input = document(body), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return PdfDocument.load(files.get("/source.pdf")!);
}

for (const complex of [false, true]) it(`binds whole ASK answers in order with SET and preserves REF styles (${complex})`, async () => {
  const pdf = await convert(field("REF Customer", run("Before assignment|"), complex)
    + run("Before ", '<w:b/><w:color w:val="FF0000"/>')
    + field('ASK Customer "Customer name" \\d "Ada Lovelace"', run("Grace ", "<w:b/>") + run("Hopper", "<w:i/>"), complex)
    + field("REF Customer", run("Old ", '<w:i/><w:color w:val="0000FF"/>') + run("cache", "<w:b/>"), complex) + run("|")
    + field('ASK Customer "Next answer"', run("Katherine Johnson"), complex)
    + field("REF Customer", "", complex) + run("|")
    + field('SET Customer "Updated"', run("Hidden SET"), complex)
    + field("REF Customer", run("Stale"), complex) + run("|")
    + field('ASK Customer "Empty answer" \\d "Ada Lovelace"', "", complex)
    + field("REF Customer", run("Must disappear"), complex)
    + '</w:p><w:p>' + field('FILLIN "Unnamed"', run("Visible answer"), complex)
    + field("REF Missing", run("Unbound"), complex) + run(" After"));
  const {glyphs} = pdf.getPage(0).evaluateDisplayList(), text = glyphs.map(g => g.unicode).join("");
  // Native Writer resolves missing references instead of preserving stale caches.
  assert.equal(text, "Error: Reference source not foundBefore Grace Hopper|Katherine Johnson|Updated|Visible answerError: Reference source not found After");
  for (const [value, font, color] of [["Before ", "Bold", {r: 1, g: 0, b: 0}], ["Grace Hopper", "Italic", {r: 0, g: 0, b: 1}]] as const) {
    const start = text.indexOf(value, "Error: Reference source not found".length);
    for (const glyph of glyphs.slice(start, start + value.length)) {assert.ok(glyph.fontName.includes(font)); assert.deepEqual(glyph.color, color);}
  }
});

for (const complex of [false, true]) it(`retains ASK assignment order through repeated table measurement (${complex})`, async () => {
  const body = field('ASK Customer "First"', run("Grace"), complex) + '</w:p><w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid><w:tr><w:tc><w:p>'
    + field("REF Customer", run("Old first"), complex) + run("|")
    + field('ASK Customer "Second"', run("Katherine"), complex) + '</w:p><w:p>'
    + field("REF Customer", run("Old second"), complex) + '</w:p></w:tc></w:tr></w:tbl><w:p>'
    + field("REF Customer", run("Old after"), complex);
  assert.equal((await convert(body)).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Grace|KatherineKatherine");
});

for (const complex of [false, true]) it(`keeps unsupported ASK instructions opaque and following field boundaries intact (${complex})`, async () => {
  const instructions = ['ASK', 'ASK "" "Prompt"', 'ASK Customer "' + "x".repeat(257) + '"'];
  const pdf = await convert(instructions.map(instruction => field(instruction, run("Cache|"), complex)).join("")
    + field('ASK Customer "Valid"', run("Grace"), complex) + run("|")
    + field("REF Customer", run("Stale"), complex) + run("|After"));
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Cache|Cache|Cache||Grace|After");
});

for (const complex of [false, true]) it(`retains large hidden ASK answers with bounded storage (${complex})`, async t => {
  const answer = 'Zoë & <name> "quoted" ' + "é🙂".repeat(6000), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let retained = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    if (decode(bytes).includes("é🙂")) retained += bytes.length;
    return write.call(this, position, bytes);
  });
  const pdf = await convert(run("Before") + field('ASK Customer "Prompt"', run(answer.slice(0, 5000)) + run(answer.slice(5000)), complex) + run("After"));
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "BeforeAfter");
  assert.ok(retained >= encode(answer).length);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps ASK PDF atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field('ASK Customer "Customer name"', run("Grace ") + run("Hopper"), true) + field("REF Customer", run("Old customer"), true));
  const saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    await this.prepare();
    if (decode(bytes) === "Grace ") {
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

for (const complex of [false, true]) it(`keeps nested result boundaries inside the completed ASK answer (${complex})`, async () => {
  const pdf = await convert(run("Before|") + field('ASK Customer "Prompt"', run("Grace ") + field("REF Unknown", run("Hopper"), complex), complex)
    + run("|") + field("REF Customer", run("Old customer"), true) + run("|After"));
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Before||Grace Hopper|After");
});
