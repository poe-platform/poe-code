import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import references from "./fixtures/docx-pdf-footer-page-order/pdf.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
// GetBodyTextNode in explanatory LibreOffice source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1/expfld.cxx anchors a footer
// at FindLastBodyContent on its first page. No live oracle in tests.
for (const reference of references) it(`orders footer sequences at the first page body end: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-footer-page-order/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  if (reference.name.startsWith("natural-")) {
    const xml = new TextDecoder().decode(readZipArchiveEntries(input).get("word/document.xml"));
    assert.ok(!xml.includes("pageBreakBefore") && !xml.includes('w:type="page"'));
    assert.equal(xml.split("Ordinary line ").length - 1, 30);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, reference.pages.length);
    for (const [index, expected] of reference.pages.entries())
      assert.deepEqual(pdf.getPage(index).extractText().trim().split("\n").filter(Boolean), expected.split("\n").filter(Boolean));
  } finally {await fs.destroy();}
});

// State invariants compose the recorded anchor rule with existing restart,
// table-measurement and shared first/default occurrence behavior.
for (const complex of [false, true]) it(`reuses arbitrary footer names before later body fields (${complex})`, async () => {
  const {createStoredZipArchive, runSofficeCli} = await import("./index.js");
  const encode = (value: string) => new TextEncoder().encode(value);
  const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const field = (name: string) => complex
    ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>SEQ ${name} \\* ARABIC</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("77")}${run(" stale")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="SEQ ${name} \\* ARABIC">${run("77")}${run(" stale")}</w:fldSimple>`;
  const cell = (name: string) => `<w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/></w:tcPr><w:p>${field(name)}</w:p></w:tc>`;
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${field("Chapter_42 \\r 9")}${run(" ")}${field("Ledger_9")}</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr>${run("Later ")}${field("Chapter_42")}${run(" ")}${field("Ledger_9")}</w:p><w:sectPr><w:footerReference w:type="first" r:id="f"/><w:footerReference w:type="default" r:id="f"/><w:titlePg/><w:pgSz w:w="6000" w:h="12000"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="3000" w:footer="400"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="f" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer.xml"/></Relationships>'),
    "word/footer.xml": encode(`<w:ftr ${ns}><w:p>${run("Footer ")}${field("Chapter_42")}</w:p><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid><w:tr>${cell("Ledger_9")}${cell("Chapter_42 \\c")}</w:tr></w:tbl><w:p>${field("Chapter_42 \\r -3")}${run(" ")}${field("Chapter_42")}${run(" ")}${field("Independent")}</w:p></w:ftr>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.ok(pdf.getPage(0).extractText().includes("9 1"));
  assert.ok(pdf.getPage(1).extractText().includes("Later -1 3"));
  const footer = (page: number) => pdf.getPage(page).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY < 150)
    .map(({unicode, fontName, fontSize, matrix, color}) => ({unicode, fontName, fontSize, matrix, color}));
  assert.equal(footer(0).map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "Footer10210-3-21");
  assert.deepEqual(footer(1), footer(0));
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps paginated footer output atomic and releases storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {RetainedPdf} = await import("./retained-pdf-storage.js");
  const {runSofficeFileCli} = await import("./index.js");
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-pdf-footer-page-order/natural-same.docx", import.meta.url)));
  const saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), failure = new Error(mode);
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  let pages = 0, reached = false, diagnostic = "";
  const finishPage = RetainedPdf.prototype.finishPage, write = PagedStorage.prototype.write;
  t.mock.method(RetainedPdf.prototype, "finishPage", async function(this: InstanceType<typeof RetainedPdf>, ...args: Parameters<typeof finishPage>) {
    const result = await finishPage.apply(this, args);
    pages++;
    return result;
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    // Fail after real pagination, when retaining anchors/rebuilding field values.
    if (pages >= 2) {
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
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});

it("anchors distinct first/default footers on their first used pages", async () => {
  const {createStoredZipArchive, runSofficeCli} = await import("./index.js");
  const encode = (value: string) => new TextEncoder().encode(value);
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const field = '<w:fldSimple w:instr="SEQ Chapter_42 \\* ARABIC"><w:r><w:t>77</w:t></w:r></w:fldSimple>';
  const paragraph = (label: string, pageBreak = false) => `<w:p>${pageBreak ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}<w:r><w:t xml:space="preserve">${label} </w:t></w:r>${field}</w:p>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${paragraph("Body")}${paragraph("Body", true)}${paragraph("Body", true)}<w:sectPr><w:footerReference w:type="default" r:id="default"/><w:footerReference w:type="first" r:id="first"/><w:titlePg/><w:pgSz w:w="6000" w:h="12000"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="1200" w:footer="400"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["first", "default"].map(name => `<Relationship Id="${name}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="${name}.xml"/>`).join("")}</Relationships>`),
    "word/first.xml": encode(`<w:ftr ${ns}>${paragraph("First")}</w:ftr>`),
    "word/default.xml": encode(`<w:ftr ${ns}>${paragraph("Default")}</w:ftr>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 3);
  for (const [index, expected] of [["Body 1", "First 2"], ["Body 3", "Default 4"], ["Body 5", "Default 4"]].entries())
    assert.deepEqual(pdf.getPage(index).extractText().trim().split("\n").filter(Boolean), expected);
});

it("anchors a footer at the last placed table row before later rows", async () => {
  const {createStoredZipArchive, runSofficeCli} = await import("./index.js");
  const encode = (value: string) => new TextEncoder().encode(value);
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const field = '<w:fldSimple w:instr="SEQ Chapter_42 \\* ARABIC"><w:r><w:t>77</w:t></w:r></w:fldSimple>';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5200"/></w:tblGrid>${Array.from({length: 25}, (_, index) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="5200" w:type="dxa"/></w:tcPr><w:p><w:r><w:t xml:space="preserve">Row ${index + 1}: </w:t></w:r>${field}</w:p></w:tc></w:tr>`).join("")}</w:tbl><w:p/><w:sectPr><w:footerReference w:type="default" r:id="f"/><w:pgSz w:w="6000" w:h="6000"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="1200" w:footer="400"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="f" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer.xml"/></Relationships>'),
    "word/footer.xml": encode(`<w:ftr ${ns}><w:p><w:r><w:t xml:space="preserve">Footer </w:t></w:r>${field}</w:p></w:ftr>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.ok(pdf.pageCount > 1);
  let rows = 0, footer = "";
  for (let page = 0; page < pdf.pageCount; page++) {
    const lines = pdf.getPage(page).extractText().trim().split("\n").filter(Boolean);
    for (const line of lines.filter(line => line.startsWith("Row "))) {
      rows++;
      assert.equal(line, `Row ${rows}: ${rows + (page ? 1 : 0)}`);
    }
    if (!page) footer = `Footer ${rows + 1}`;
    assert.ok(lines.includes(footer), lines.join("\n"));
  }
  assert.equal(rows, 25);
  assert.deepEqual(files.get("/source.docx"), input);
});
