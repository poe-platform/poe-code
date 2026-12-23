import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-set-field/expected.json" with {type: "json"};
import emptySetReferences from "./fixtures/docx-odt-empty-set-field/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
// Recorded actual Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0:
// body PDF evaluates each REF against the preceding SET, including reassignment.
// The same six input hashes also cover the editable ODT caches in the sibling suite.
for (const reference of references) it(`evaluates recorded body SET/REF in PDF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-set-field/${reference.name}.docx`, import.meta.url)));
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
    if (!reference.name.startsWith("hidden")) expected.push("Field 2: Ada Lovelace End.");
    if (reference.name.startsWith("reassign")) expected.push("Field 3:  End.", "Field 4: Grace Hopper End.");
    for (const [index, text] of [expected.join(""), "Body page two."].entries()) {
      const {glyphs} = pdf.getPage(index).evaluateDisplayList();
      assert.equal(glyphs.map(g => g.unicode).join(""), text);
      assert.ok(glyphs.every(g => g.fontName === "LiberationSans" && g.fontSize === 12));
    }
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 7))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(7))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}

// Recorded actual Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0:
// both body encodings display an empty REF for CUSTOMER/customer after SET Customer.
// ODT still retains the authored name and Old customer cache (covered by its suite).
for (const [name, display] of [["Customer", "Ada Lovelace"], ["CUSTOMER", ""], ["customer", ""]])
for (const complex of [false, true]) it(`evaluates recorded ASCII REF display: ${name} (${complex})`, async () => {
  const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
  const body = run("Field 1: ", font) + field('SET Customer "Ada Lovelace"', run("Old assignment", font), complex) + run(" End.", font)
    + '</w:p><w:p>' + run("Field 2: ", font) + field(`REF ${name}`, run("Old customer", font), complex) + run(" End.", font)
    + '</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr>' + run("Body page two.", font);
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`)});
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
    for (const [index, text] of [`Field 1:  End.Field 2: ${display} End.`, "Body page two."].entries()) {
      const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(glyphs.map(g => g.unicode).join(""), text);
      assert.ok(glyphs.every(g => g.fontName === "LiberationSans" && g.fontSize === 12));
      assert.ok(Math.abs(glyphs[0]!.matrix[4] - 90) < 0.15);
      if (index === 0 && display === "") {
        const firstLine = "Field 1:  End.".length;
        glyphs.slice(firstLine).forEach((glyph, i) => assert.ok(Math.abs(glyph.matrix[4] - glyphs[i]!.matrix[4]) < 0.1));
      }
    }
  } finally {await fs.destroy();}
});

for (const complex of [false, true]) it(`evaluates ordered, empty and styled body references once (${complex})`, async () => {
  const body = field("REF Customer", run("Before assignment|"), complex)
    + field("REF CUSTOMER", run("Before case assignment|"), complex)
    + field('SET Customer Ada Lovelace', run("Hidden"), complex)
    + run("Before ", '<w:b/><w:color w:val="FF0000"/>')
    + field('REF "Customer" \\* MERGEFORMAT', run("Old", '<w:i/><w:color w:val="0000FF"/>') + run(" cache"), complex)
    + run(" After|") + '</w:p><w:p>'
    + field('SET Other "Other"', "", complex)
    + field('SET Customer "Grace Hopper"', run("Hidden again"), complex)
    + field("REF Customer", "", complex) + run("|")
    + field('SET Customer ""', "", complex) + field("REF Customer", run("Must disappear"), complex)
    + field("REF Other", run("Other cache"), complex) + run("|")
    + '<w:bookmarkStart w:id="1" w:name="Bookmark"/>' + run("Bookmark value|") + '<w:bookmarkEnd w:id="1"/>'
    + field("REF Bookmark", run("Bookmark cache|"), complex)
    + field("REF customer", run("Different case|"), complex)
    + field('SET ÄCustomer "Unicode"', "", complex)
    + field("REF äcustomer", run("Unicode cache|"), complex)
    + field("REF Missing", run("Unknown cache|"), complex)
    + field("REF Other \\x", run("Unsupported|"), complex);
  const input = document(body), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {glyphs} = PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList();
  const text = glyphs.map(g => g.unicode).join("");
  assert.equal(text, "Error: Reference source not found".repeat(2) + "Before Ada Lovelace After|Grace Hopper|Other|Bookmark value|Bookmark value|" + "Error: Reference source not found".repeat(2) + "Unsupported|");
  for (const [value, font, color] of [["Before ", "Bold", {r: 1, g: 0, b: 0}], ["Ada Lovelace", "Italic", {r: 0, g: 0, b: 1}]] as const) {
    const start = text.indexOf(value, "Error: Reference source not found".repeat(2).length);
    for (const glyph of glyphs.slice(start, start + value.length)) {assert.ok(glyph.fontName.includes(font)); assert.deepEqual(glyph.color, color);}
  }
  const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(txt.exitCode, 0, txt.stderr);
  assert.deepEqual(files.get("/source.txt"), encode("\ufeffBefore assignment|Before case assignment|Before Old cache After|\n|Must disappearOther cache|Bookmark value|Bookmark cache|Different case|Unicode cache|Unknown cache|Unsupported|\n"));
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const complex of [false, true]) it(`keeps body field order through repeated table layout (${complex})`, async () => {
  const body = field('SET Customer "Ada"', "", complex) + '</w:p><w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid><w:tr><w:tc><w:p>'
    + field("REF Customer", run("Old first"), complex) + run("|")
    + field('SET Customer "Grace"', "", complex) + '</w:p><w:p>'
    + field("REF Customer", run("Old second"), complex) + '</w:p></w:tc></w:tr></w:tbl><w:p>'
    + field("REF Customer", run("Old after"), complex);
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Ada|GraceGrace");
});

it("keeps unsupported and oversized SET/REF instructions cached in PDF", async () => {
  const instructions = ['REF', 'REF "Customer', 'REF Customer extra', 'REF Customer'.padEnd(257)];
  const body = field('SET Customer "Ada"', "", false)
    + field('SET Missing', "", true)
    + field('SET Customer "Wrong"'.padEnd(257), run("Opaque|"), false)
    + instructions.map(instruction => field(instruction, run("Cache|"), false) + field(instruction, run("Cache|"), true)).join("")
    + field("REF Customer", run("Old"), true);
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Opaque|" + "Cache|".repeat(instructions.length * 2) + "Ada");
});

for (const [name, empty, complex] of [["Customer", false, true], ["CUSTOMER", false, true], ["Customer", true, false], ["Customer", true, true]] as const)
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps evaluated reference PDF atomic and bounded (${name}, empty=${empty}, complex=${complex}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const cache = (mode === "storage failure" || mode === "cancel storage" ? "Saved ".repeat(3000) : "Saved ") + "café & <answer>";
  const input = document(empty ? field('SET Customer ""', run(cache), complex) + field(`REF ${name}`, run("Old customer"), complex)
    : field('SET Source Ada Lovelace', "", true) + field('SET Customer " Source "', run("Old assignment"), true) + field(`REF ${name}`, run("Old customer"), true));
  const saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (empty ? decode(bytes).includes("café & <answer>") : decode(bytes) === " Source ") {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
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

// Ten recorded actual Matbee 2.7.2 WASM direct PDFs (same wrapper as above):
// exactly empty SET adopts the complete saved result; nonempty/space values win.
// Reuse the byte-verified input parts from the editable-format regression.
for (const reference of emptySetReferences) it(`evaluates the recorded empty SET value in PDF: ${reference.name}`, async () => {
  const body = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-empty-set-field/${reference.name}.xml`, import.meta.url)));
  assert.equal(createHash("sha256").update(body).digest("hex"), reference.documentSHA256);
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-set-field/hidden-body-simple.docx", import.meta.url))));
  parts.set("word/document.xml", body);
  const input = createStoredZipArchive(Object.fromEntries(parts));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(files.get("/source.docx"), input);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (const [index, text] of [`Field 3:  End.Field 4: ${reference.value} End.`, "Body page two."].entries()) {
    const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), text);
    assert.ok(glyphs.every(glyph => glyph.fontName === "LiberationSans" && glyph.fontSize === 12));
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - 90) < 0.15);
  }
});

for (const complex of [false, true]) it(`captures the complete empty SET result with ordered REF styles (${complex})`, async () => {
  const body = field('SET Alias ""', run("Saved ", '<w:b/><w:color w:val="FF0000"/>')
      + run("answer", '<w:i/><w:color w:val="0000FF"/>'), complex)
    + field('SET Captured " Alias "', run("Ignored"), complex)
    + run("Before ", '<w:b/><w:color w:val="FF0000"/>')
    + field("REF Alias", run("Old", '<w:i/><w:color w:val="0000FF"/>') + run(" cache"), complex)
    + run(" After|") + field('SET Alias "Replacement"', run("Ignored again"), complex)
    + field("REF Captured", run("Old captured"), complex) + run("|")
    + field("REF Alias", run("Old alias"), complex) + run("|")
    + field("REF ALIAS", run("Wrong case"), complex) + run("|")
    + field('SET Empty ""', "", complex) + field("REF Empty", run("Must disappear"), complex);
  const input = document(body), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const {glyphs} = PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList();
  const text = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(text, "Before Saved answer After|Saved answer|Replacement||");
  for (const [value, font, color] of [["Before ", "Bold", {r: 1, g: 0, b: 0}], ["Saved answer", "Italic", {r: 0, g: 0, b: 1}]] as const) {
    const start = text.indexOf(value);
    for (const glyph of glyphs.slice(start, start + value.length)) {assert.ok(glyph.fontName.includes(font)); assert.deepEqual(glyph.color, color);}
  }
});

for (const complex of [false, true]) it(`looks up a saved SET result across storage chunks (${complex})`, async () => {
  const input = document(field('SET Source&café "Saved answer"', "", complex)
    + field('SET Alias ""', run(" ".repeat(16383) + "Source&caf") + run("é "), complex)
    + field("REF Alias", run("Old answer"), complex));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const {glyphs} = PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Saved answer");
});
