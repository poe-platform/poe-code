import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-empty-cell-font/metrics.json" with {type: "json"};
import breakMeasurements from "./fixtures/docx-cell-break-font/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) < 0.002, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM metrics; the full matrix runs once per renderer.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of [...measurements, ...breakMeasurements].filter(sample => route === "command" || route === "sync" || sample.name.includes("courier-24")))
it(`sizes empty cell paragraphs from their font: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${sample.name.startsWith("cell-break") ? "docx-cell-break-font" : "docx-empty-cell-font"}/${sample.name}.docx`, import.meta.url)));
  const display = await convert(input, route);
  const filled = sample.name.endsWith("-filled");
  assert.equal(display.glyphs.map(g => g.unicode).join(""), `${filled ? sample.name.startsWith("cell-break") ? "XXXX" : "XX" : ""}Row 2 cell 1Row 2 cell 2`);
  for (const glyph of display.glyphs.filter(g => g.unicode === "R")) close(792 - glyph.baselineY, sample.nextRowBaseline, "next row baseline");
  const cells = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
  assert.equal(cells.length, 2);
  for (const cell of cells) close(cell.height, sample.nextRowBaseline - 82.3, "first row height");
});

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
function authored(filled: boolean | string, inheritance: "mark" | "style" | "default" | "ordinary", spacing = "", row = "", padding = 0) {
  const family = inheritance === "ordinary" ? "Arial" : "Courier New", size = inheritance === "ordinary" ? 11 : 24;
  const font = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>`;
  const mark = inheritance === "mark" ? `<w:rPr>${font}</w:rPr>` : inheritance === "style" ? '<w:pStyle w:val="Child"/>' : "";
  const paragraph = `<w:p><w:pPr>${mark}${spacing}</w:pPr>${typeof filled === "string" ? filled : filled ? `<w:r><w:rPr>${font}</w:rPr><w:t>X</w:t></w:r>` : ""}</w:p>`;
  const cell = `<w:tc><w:tcPr><w:shd w:fill="CCFFFF"/><w:tcMar><w:top w:w="${padding * 20}"/><w:bottom w:w="${padding * 20}"/></w:tcMar></w:tcPr>${paragraph}</w:tc>`;
  const styles = inheritance === "default" ? `<w:docDefaults><w:rPrDefault><w:rPr>${font}</w:rPr></w:rPrDefault></w:docDefaults>` : inheritance === "style" ? `<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${font}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style>` : "";
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:trPr>${row}</w:trPr>${cell}</w:tr><w:tr><w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr><w:t>Next</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}>${inheritance === "default" ? "" : '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>'}${styles}</w:styles>`)
  });
}
for (const route of ["command", "sync"] as const) {
  for (const inheritance of ["mark", "style", "default", "ordinary"] as const)
  it(`uses ${inheritance} fonts for empty cell lines (${route})`, async () => {
    const empty = await convert(authored(false, inheritance), route), filled = await convert(authored(true, inheritance), route);
    assert.equal(empty.glyphs.map(g => g.unicode).join(""), "Next");
    assert.deepEqual(empty.paths, filled.paths);
    assert.deepEqual(empty.glyphs.map(({unicode, matrix, fontSize}) => ({unicode, matrix, fontSize})), filled.glyphs.slice(1).map(({unicode, matrix, fontSize}) => ({unicode, matrix, fontSize})));
  });
  for (const inheritance of ["mark", "style", "default", "ordinary"] as const)
  for (const separator of ["<w:br/>", "<w:cr/><w:br/>"])
  it(`sizes break-only lines with ${inheritance} fonts: ${separator} (${route})`, async () => {
    // A break is a run: its document default applies independently of the paragraph mark.
    const font = inheritance === "ordinary" || inheritance === "mark" ? '<w:rFonts w:ascii="Arial"/><w:sz w:val="22"/>' : '<w:rFonts w:ascii="Courier New"/><w:sz w:val="48"/>';
    const empty = await convert(authored(`<w:r>${separator}</w:r>`, inheritance), route);
    const filled = await convert(authored(`<w:r><w:rPr>${font}</w:rPr><w:t>X</w:t>${separator}<w:t>X</w:t></w:r>`, inheritance), route);
    assert.equal(empty.glyphs.map(g => g.unicode).join(""), "Next");
    assert.deepEqual(empty.paths, filled.paths);
    assert.deepEqual(empty.glyphs.map(({unicode, matrix, fontSize, fontName}) => ({unicode, matrix, fontSize, fontName})), filled.glyphs.slice(2).map(({unicode, matrix, fontSize, fontName}) => ({unicode, matrix, fontSize, fontName})));
  });
  for (const [label, content, control] of [
    ["direct break size", '<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="16"/></w:rPr><w:br/><w:br/></w:r>', '<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="16"/></w:rPr><w:t>X</w:t><w:br/><w:t>X</w:t><w:br/><w:t>X</w:t></w:r>'],
    ["surrounding text", '<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>A</w:t></w:r><w:r><w:rPr><w:sz w:val="96"/></w:rPr><w:br/></w:r><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>B</w:t></w:r>', '<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>A</w:t><w:br/><w:t>B</w:t></w:r>'],
    ["trailing text font", '<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>A</w:t><w:br/></w:r>', '<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>A</w:t><w:br/><w:t>X</w:t></w:r>']
  ] as const) it(`preserves ${label} metrics (${route})`, async () => {
    const actual = await convert(authored(content, "default"), route), expected = await convert(authored(control, "default"), route);
    assert.deepEqual(actual.paths, expected.paths);
    assert.deepEqual(actual.glyphs.slice(-4).map(({unicode, matrix, fontSize, fontName}) => ({unicode, matrix, fontSize, fontName})), expected.glyphs.slice(-4).map(({unicode, matrix, fontSize, fontName}) => ({unicode, matrix, fontSize, fontName})));
  });
  for (const [name, spacing, row, padding, height] of [
    ["double line", '<w:spacing w:line="480"/>', "", 0, 39.85],
    ["exact line", '<w:spacing w:line="300" w:lineRule="exact"/>', "", 0, 15],
    ["minimum line", '<w:spacing w:line="800" w:lineRule="atLeast"/>', "", 0, 40],
    ["exact row", "", '<w:trHeight w:val="800" w:hRule="exact"/>', 0, 40],
    ["minimum row", "", '<w:trHeight w:val="800" w:hRule="atLeast"/>', 0, 40],
    ["padding", "", "", 3, 33.2]
  ] as const) it(`retains ${name} with empty paragraph metrics (${route})`, async () => {
    const empty = await convert(authored(false, "mark", spacing, row, padding), route);
    const filled = await convert(authored(true, "mark", spacing, row, padding), route);
    assert.deepEqual(empty.paths, filled.paths);
    assert.deepEqual(empty.glyphs.map(({unicode, matrix, fontSize}) => ({unicode, matrix, fontSize})), filled.glyphs.slice(1).map(({unicode, matrix, fontSize}) => ({unicode, matrix, fontSize})));
    const rect = empty.paths.flatMap(path => path.segments).find(segment => segment.kind === "rect")!;
    assert.equal(rect.kind, "rect");
    if (rect.kind === "rect") close(rect.height, height, "row height");
  });
}

for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps empty cell layout bounded and atomic on ${failure}`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-cell-break-font/cell-break-font-next-courier-24-break.docx", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 1 1 rg")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("cell storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const context = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = runSofficeFileCli(args, {...context, filesystem: fs, limits});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "empty cell paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
