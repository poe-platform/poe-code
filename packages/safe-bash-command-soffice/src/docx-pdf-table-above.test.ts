import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml} from "@poe-code/safe-fs/xml";
import {docxTableAboveSync} from "./docx-table-above-sync.js";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {OfficeXml} from "./retained-office-xml.js";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(complex: boolean, instruction = "= SUM(ABOVE)", cache = run("77")) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 7))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(7))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
const cell = (content: string, properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr><w:p>${content}</w:p></w:tc>`;
const row = (...cells: string[]) => `<w:tr>${cells.join("")}</w:tr>`;
const table = (rows: string) => `<w:tbl><w:tblPr/>${rows}</w:tbl>`;
function document(body: string, tail = "") {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:p><w:r><w:br w:type="page"/></w:r>${run("Body page two.")}${tail}</w:p></w:body></w:document>`)});
}
async function convert(input: Uint8Array, sync: boolean) {
  const original = input.slice();
  if (sync) {
    const files = new Map([["/source.docx", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/source.docx"), original);
    return PdfDocument.load(files.get("/output/source.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    return PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 WASM:
// simple/complex SUM(ABOVE) over plain cells 2,3 displays 5, with two pages.
// Literal 77/5 controls keep their text; standalone arithmetic keeps cache 77.
// No native reference or live oracle runs in these tests.
// Exact glyph origins from the same WASM recording. Low-resolution raster
// equality is insufficient: the missing field boundary differs at 576/720 DPI.
const prefixX = [90.1, 90.1, 90.1, 98.092, 104.764, 110.764, 119.428, 126.1, 130.096, 133.42];
const bodyX = [90.1, 98.092, 104.764, 111.436, 117.436, 120.76, 127.432, 134.104, 140.776, 147.448, 150.772, 154.096, 162.76, 169.432];
for (const sync of [false, true]) for (const complex of [false, true])
for (const mode of ["field", "77", "5"] as const)
it(`preserves recorded table formula and literal glyph origins (${sync}, ${complex}, ${mode})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const rows = row(cell(run("2"))) + row(cell(run("3"))) + row(cell(run("Answer: ") + (mode === "field" ? field(complex) : run(mode)) + run(" End.")));
  const input = createStoredZipArchive({
    "word/settings.xml": encode(`<w:settings ${ns}><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat></w:settings>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblW w:w="2400" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>${rows}</w:tbl><w:p><w:pPr><w:pageBreakBefore/></w:pPr>${run("Body page two.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`)
  });
  const pdf = await convert(input, sync);
  assert.equal(pdf.pageCount, 2);
  const suffixX = mode === "field" ? [136.8, 143.45, 146.774, 154.766, 161.438, 168.11]
    : mode === "77" ? [136.744, 143.416, 150.088, 153.412, 161.404, 168.076, 174.748]
      : [136.744, 143.416, 146.74, 154.732, 161.404, 168.076];
  for (const [index, x] of [[...prefixX, ...suffixX], bodyX].entries()) {
    const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(glyphs.map(g => g.unicode).join(""), index ? "Body page two." : `23Answer: ${mode === "77" ? "77" : "5"} End.`);
    for (const [i, glyph] of glyphs.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - x[i]!) < 0.00002, `page ${index + 1} glyph ${i}: x=${glyph.matrix[4]}, expected ${x[i]}`);
      const y = index || i === 0 ? 83.25 : i === 1 ? 109.1 : 134.95;
      assert.ok(Math.abs(glyph.matrix[5] - (792 - y)) < 0.00002);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
});
for (const sync of [false, true]) for (const complex of [false, true])
it(`uses the owning column/table and preserves cache fonts and standalone fields (${sync}, ${complex})`, async () => {
  const cache = run("7", '<w:i/><w:color w:val="663399"/>') + run("7", "<w:b/>");
  const input = document(table(row(cell(run("100")), cell(run("10"))) + row(cell(run("200")), cell(run("3"))) +
    row(cell(run("Literal 77")), cell(run("Answer: ") + field(complex, "= SUM(ABOVE)", cache) + run(" End.", "<w:b/>")))) +
    table(row(cell(run("2"))) + row(cell(run("3"))) + row(cell(field(complex)))),
    run(" Standalone: ") + field(complex, "= 2 + 3") + run(" / ") + field(complex, "= (2 + 3) * 4") + run(" / ") + field(complex));
  const pdf = await convert(input, sync);
  assert.equal(pdf.pageCount, 2);
  const page = pdf.getPage(0), text = page.extractText();
  assert.ok(text.includes("Answer: 13 End."), text);
  assert.ok(text.includes("Literal 77"), text);
  assert.ok(text.trim().endsWith("5"), text);
  assert.equal(pdf.getPage(1).extractText().trim(), "Body page two. Standalone: 77 / 77 / 77");
  const glyphs = page.evaluateDisplayList().glyphs;
  const total = glyphs.find(glyph => glyph.unicode === "3" && glyph.fontName?.includes("Italic"))!;
  assert.ok(total);
  assert.deepEqual(total.color, {r: 0.4, g: 0.2, b: 0.6});
  assert.equal(total.fontSize, 12);
  assert.ok(glyphs.find(glyph => glyph.unicode === "E" && glyph.fontName?.includes("Bold")));
});
for (const sync of [false, true]) for (const [value, result] of [["12.5%", "3.13"], ["25 %", "3.25"]] as const)
it(`keeps percentage presentation coherent through the public PDF route (${sync}, ${value})`, async () => {
  const input = document(table(row(cell(run(value))) + row(cell(run("3"))) + row(cell(run("Answer: ") + field(true) + run(" End.")))));
  const pdf = await convert(input, sync);
  assert.equal(pdf.pageCount, 2);
  assert.ok(pdf.getPage(0).extractText().includes(`Answer: ${result} End.`));
  assert.ok(pdf.getPage(0).extractText().includes(value));
  assert.equal(pdf.getPage(1).extractText().trim(), "Body page two.");
});
for (const sync of [false, true]) it(`keeps unsupported formula instructions and numeric input opaque (${sync})`, async () => {
  const instructions = ["= SUM(ABOVE)".padEnd(257), "= SUM(ABOVE)+1", "=SUM(LEFT)", "=SUM(A1:A2)", "=2+3"];
  const body = table(row(cell(run("2"))) + row(cell(run("3"))) + row(cell(instructions.map(instruction => field(true, instruction) + run(" ")).join("")))) +
    ["9007199254740992", "1.2.5", "1e309"].map(value => table(row(cell(run(value))) + row(cell(field(false))))).join("");
  const text = (await convert(document(body), sync)).getPage(0).extractText();
  assert.ok(text.includes("77 77 77 77 77"), text);
  assert.equal(text.split("77").length - 1, 8);
});

for (const mode of ["cancel range", "storage failure", "cancel publication", "output limit"] as const)
it(`keeps calculated PDF publication atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(table(row(cell(run("2"))) + row(cell(run("3"))) + row(cell(field(true)))));
  const saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes) === "5") { reached = true; if (mode === "storage failure") throw failure; }
    return write.call(this, position, bytes);
  });
  const elements = OfficeXml.prototype.elements;
  t.mock.method(OfficeXml.prototype, "elements", async function*(this: OfficeXml, ...args: Parameters<OfficeXml["elements"]>) {
    yield* elements.apply(this, args);
    if (mode === "cancel range" && args[2].includes("gridBefore")) { reached = true; controller.abort(failure); }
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

for (const sync of [false, true]) it(`replaces a long split cache once before PDF layout (${sync})`, async () => {
  const input = document(table(row(cell(run("2"))) + row(cell(run("3"))) +
    row(cell(run("Answer: ") + field(true, "= SUM(ABOVE)", run("x".repeat(16383) + "🚀") + run("stale")) + run(" End.")))));
  const pdf = await convert(input, sync);
  assert.equal(pdf.pageCount, 2);
  assert.ok(pdf.getPage(0).extractText().trim().endsWith("Answer: 5 End."));
});
it("bounds buffered range lookup and refuses ambiguous grids and unsafe sums", () => {
  const inspect = (rows: string, column = 0) => {
    const root = parseXml(`<w:tbl xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${rows}</w:tbl>`);
    const target = root.children.at(-1)!.children.at(-1)!;
    return docxTableAboveSync(root, target, column);
  };
  assert.deepEqual(inspect(row(cell(run("1"))).repeat(1023) + row(cell(field(false)))), {range: "<A1023:A1>", result: "1023"});
  assert.equal(inspect(row(cell(run("1"))).repeat(1024) + row(cell(field(false)))), undefined);
  assert.equal(inspect(row(cell(run("2"))) + row(cell(field(false))), 63), undefined);
  assert.deepEqual(inspect(row(cell(run("12.5 %"))).repeat(1023) + row(cell(field(false)))), {range: "<A1023:A1>", result: "127.88"});
  assert.equal(inspect(row(cell(run("12.5 %"))).repeat(1024) + row(cell(field(false)))), undefined);
  for (const rows of [
    row(cell(run("2"), '<w:vMerge w:val="restart"/>')) + row(cell(field(false))),
    row(cell(run("9007199254740991"))) + row(cell(run("1"))) + row(cell(field(false))),
    row(cell(run("1".repeat(257)))) + row(cell(field(false))),
    row(cell(run("2")), cell(run("3"))) + row(cell(field(false))),
    row(cell(run("2"))) + '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>' + cell(field(false)) + '</w:tr>'
  ]) assert.equal(inspect(rows), undefined);
});
