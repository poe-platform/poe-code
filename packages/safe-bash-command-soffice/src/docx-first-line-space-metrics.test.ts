import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import samples from "./fixtures/docx-first-line-space-metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.001, `${actual} != ${expected}`);
function run(text: string, size = 14, family = "Courier New", properties = "") {
  return `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:kern w:val="0"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
}
function document(paragraphs: string, height = 15840) {
  return createStoredZipArchive({
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="5760" w:h="${height}"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)
  });
}
function paragraph(runs: string) {return `<w:p><w:pPr><w:ind w:left="360"/></w:pPr>${runs}</w:p>`;}
function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/input.docx", input], ["/output/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual([...files.keys()], ["/input.docx", "/output/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  near(page.height, 792);
  return page.evaluateDisplayList();
}

// Compact glyph traces recorded from actual Matbee 2.7.2 /
// LibreOfficeDev 24.8.8.0.0 WASM. Inputs retain the recorded run/section properties.
// No reference executable is used by these tests.
for (const sample of samples) it(`plain DOCX first-line metrics ${JSON.stringify(sample.prefix)} ${sample.size}pt before ${sample.family}`, () => {
  const page = convert(document(paragraph(run(sample.prefix, sample.size, "Arial") + run("T", 14, sample.family))));
  assert.equal(page.glyphs.length, sample.glyphs.length);
  for (const [i, glyph] of page.glyphs.entries()) {
    const expected = sample.glyphs[i]!;
    assert.equal(glyph.unicode, expected.text);
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    near(glyph.matrix[4], expected.x);
    near(792 - glyph.baselineY, expected.y);
  }
  assert.equal(page.paths.length, 0);
  assert.equal(page.images.length, 0);
});

const blank = run("  ", 24, "Arial"), text = run("T");
// The following paragraph exposes descent/advance errors that a first-baseline
// assertion alone misses. Continuation and empty-line values are unchanged controls.
for (const [name, content, lines] of [
  ["leading", paragraph(blank + text), [["  T", 83.65], ["After", 99.5]]],
  ["internal", paragraph(text + blank + text), [["T  T", 83.65], ["After", 99.5]]],
  ["trailing", paragraph(text + blank), [["T", 83.65], ["After", 99.5]]],
  ["hard-break continuation", paragraph(run("A</w:t><w:br/><w:t>T") + blank + text), [["A", 83.65], ["T  T", 110.4], ["After", 127.1]]],
  ["wrapped continuation", paragraph(run("TTTTTTTTTTTTTT T") + blank + run("T T T T T T T T T T T T T T T T T T T")),
    [["TTTTTTTTTTTTTT", 83.65], ["T  T T T T T T ", 110.4], ["T T T T T T T ", 127.1], ["T T T T T T", 142.95], ["After", 158.8]]],
  ["empty first line", paragraph(run("</w:t><w:br/><w:t>") + blank + text), [["  T", 110.4], ["After", 127.1]]],
  ["empty last line", paragraph(text + run("</w:t><w:br/><w:t>")), [["T", 83.65], ["After", 112.15]]],
  ["empty paragraph", paragraph(""), [["After", 96.3]]],
  ["empty run", paragraph(run("", 36, "Arial") + text), [["T", 83.65], ["After", 99.5]]],
  ["all blank", paragraph(blank), [["After", 96.3]]],
  ["mixed all blank", paragraph(blank + run(" ", 36, "Times New Roman")), [["After", 96.3]]],
  ["single preserved blank", paragraph(run(" ", 24, "Arial")), [[" ", 82.3], ["After", 96.3]]],
  ["mixed visible run", paragraph(run(" A ", 24, "Arial") + text), [[" A T", 94.55], ["After", 111.25]]],
  ["blank first line of a continued run", paragraph(run("  </w:t><w:br/><w:t>A", 24, "Arial") + text), [["AT", 122.15], ["After", 138.85]]]
] as const) it(`preserves plain DOCX ${name} and following paragraph geometry`, () => {
  const page = convert(document(content + paragraph(run("After"))));
  const baselines = [...new Set(page.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, lines.length);
  for (const [index, y] of baselines.entries()) {
    const expected = lines[index]!;
    near(792 - y, expected[1]);
    assert.equal(page.glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join(""), expected[0]);
  }
});

it("keeps equivalent run boundaries and different blank formatting out of visible metrics", () => {
  const whole = convert(document(paragraph(blank + text)));
  for (const [runs, positions] of [[run(" ", 24, "Arial") + run(" ", 24, "Arial"), [90.1, 96.748, 103.45]],
    [run(" ", 24, "Arial", '<w:color w:val="FF0000"/>') + run(" ", 24, "Arial", '<w:color w:val="0000FF"/>'), [90.1, 96.75, 103.4]]] as const) {
    const split = convert(document(paragraph(runs + text)));
    assert.deepEqual(split.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.baselineY]),
      whole.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.baselineY]));
    // A formatting boundary keeps its own device-rounded advance.
    split.glyphs.forEach((glyph, index) => near(glyph.matrix[4], positions[index]!));
  }
});

it("does not suppress a visible glyph's font box or replace output on an oversized line", () => {
  const input = document(paragraph(blank + run("T", 96)), 4320), previous = encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("taller than the text column"), result.stderr);
  assert.deepEqual([...files], [["/input.docx", input], ["/input.pdf", previous]]);
});

for (const mode of ["success", "input limit", "output limit", "storage", "cancel publication"] as const)
it(`keeps first-line blank command conversion bounded and atomic (${mode})`, async t => {
  const input = document(paragraph(blank + text)), original = input.slice(), previous = encode("previous PDF");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), stopped = new Error(mode);
  let writes = 0, published = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && mode === "storage") throw stopped;
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      return backing.publish!(args[0], args[1], (async function* () {
        for await (const bytes of args[2]) {
          assert.ok(bytes.length <= 16384); published++;
          if (mode === "cancel publication") controller.abort(stopped);
          yield bytes;
        }
      })(), args[3]);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", previous);
    const execute = async () => createSofficeCommand({limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (mode === "success") {
      assert.equal((await execute()).exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(await readFuseFile(backing, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), "  T");
      for (const glyph of glyphs) near(792 - glyph.baselineY, 83.65);
      near(glyphs[2]!.matrix[4], 103.45);
    } else if (mode === "storage") {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(diagnostic.includes("storage"), diagnostic);
    } else await assert.rejects(execute, mode === "cancel publication" ? (error: unknown) => error === stopped : {message: mode === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    if (mode !== "input limit") assert.ok(writes > 0);
    if (mode === "storage") assert.equal(writes, 8);
    if (mode === "cancel publication" || mode === "success") assert.ok(published > 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), original);
    if (mode !== "success") assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

it("counts skipped blank spans as covered rather than inserting default-font metrics", () => {
  const small = run("T", 8), after = paragraph(run("After", 8));
  const control = convert(document(paragraph(small) + after));
  const actual = convert(document(paragraph(blank + small) + after));
  assert.deepEqual(actual.glyphs.filter(g => g.unicode !== " ").map(g => [g.unicode, g.fontSize, g.baselineY]),
    control.glyphs.map(g => [g.unicode, g.fontSize, g.baselineY]));
  near(actual.glyphs[2]!.matrix[4] - control.glyphs[0]!.matrix[4], 13.35);
});
