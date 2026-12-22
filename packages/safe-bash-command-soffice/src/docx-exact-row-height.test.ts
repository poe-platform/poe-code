import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommands, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const routes = ["sync", "bytes", "file", "soffice", "libreoffice"] as const;
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (text: string, height?: number | string, header = false) => `<w:tr><w:trPr>${height === undefined ? "" : `<w:trHeight w:val="${height}" w:hRule="exact"/>`}${header ? "<w:tblHeader/>" : ""}</w:trPr><w:tc>${paragraph(text)}</w:tc><w:tc>${paragraph("Beta")}</w:tc></w:tr>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = { stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }} };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommands().find(command => command.name === route)!.execute({command: route, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (result.exitCode) assert.deepEqual(output, previous, "failed conversion preserves the destination");
    return {...result, stderr: "stderr" in result ? result.stderr : stderr, output};
  } finally { await fs.destroy(); }
}

for (const route of routes) {
  for (const height of [1200, 2400, 1201]) it(`honors exact DOCX row heights (${height} twips, ${route})`, async () => {
    const result = await convert(document(`<w:tbl>${row("First Alpha", height)}${row("Second Alpha", height)}</w:tbl>${paragraph("After table")}`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "First AlphaBetaSecond AlphaBetaAfter table");
    for (const [offset, y] of [[0, 709.3], [15, 709.3 - height / 20], [31, 709.3 - height / 10]])
      assert.ok(Math.abs(glyphs[offset!]!.baselineY - y!) < 0.001, `baseline ${glyphs[offset!]!.baselineY} != ${y}`);
  });
}

for (const route of ["sync", "soffice"] as const) {
  it(`combines fixed column widths with exact row heights (${route})`, async () => {
    const properties = '<w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="4000"/></w:tblGrid>';
    const rows = ["A", "B"].map((label, index) => `<w:tr><w:trPr><w:trHeight w:val="${(index + 1) * 1200}" w:hRule="exact"/></w:trPr>${[label, "Beta"].map(text => `<w:tc><w:tcPr><w:shd w:fill="FFFFFF"/></w:tcPr>${paragraph(text)}</w:tc>`).join("")}</w:tr>`).join("");
    const result = await convert(document(`<w:tbl>${properties}${rows}</w:tbl>${paragraph("After")}`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABetaBBetaAfter");
    assert.deepEqual([0, 1, 5, 6, 10].map(offset => [display.glyphs[offset]!.matrix[4], display.glyphs[offset]!.baselineY]), [[77.5, 709.3], [177.5, 709.3], [77.5, 649.3], [177.5, 649.3], [72.1, 529.3]]);
    // Authored fills expose both row heights and column widths without implicit borders.
    assert.deepEqual(display.paths.map(path => path.segments[0]), [
      {kind: "rect", x: 72, y: 660, width: 100, height: 60},
      {kind: "rect", x: 172, y: 660, width: 200, height: 60},
      {kind: "rect", x: 72, y: 540, width: 100, height: 120},
      {kind: "rect", x: 172, y: 540, width: 200, height: 120}
    ]);
  });

  it(`keeps automatic rows and later tables independent of exact heights (${route})`, async () => {
    const result = await convert(document(`<w:tbl>${row("A", 1200)}${row("B")}${row("C", 2400)}</w:tbl><w:tbl>${row("D")}</w:tbl>${paragraph("After")}`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABetaBBetaCBetaDBetaAfter");
    const [a, b, c, d, after] = [0, 5, 10, 15, 20].map(offset => glyphs[offset]!.baselineY);
    assert.equal(a! - b!, 60);
    assert.ok(b! - c! > 0, "automatic row reserves its content height");
    assert.equal(c! - d!, 120, "exact height before the next table");
    assert.ok(Math.abs(d! - after! - (b! - c!)) < 0.002, "later automatic row keeps its own height");
  });

  it(`rejects a later exact row that cannot fit with its repeated header (${route})`, async () => {
    const result = await convert(document(`<w:tbl>${row("Header", 2400, true)}${row("A", 1200)}${row("B", 12000)}</w:tbl>`), route);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /row height/);
  });

  it(`paginates exact rows and repeats headers with their own heights (${route})`, async () => {
    const result = await convert(document(`<w:tbl>${row("Header", 1200, true)}${row("A", 6000)}${row("B", 2400)}${row("C", 6000)}</w:tbl>${paragraph("After")}`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    const pages = [0, 1].map(index => pdf.getPage(index).evaluateDisplayList().glyphs);
    assert.equal(pages[0]!.map(g => g.unicode).join(""), "HeaderBetaABetaBBeta");
    assert.equal(pages[1]!.map(g => g.unicode).join(""), "HeaderBetaCBetaAfter");
    assert.deepEqual([pages[0]![0]!.baselineY, pages[0]![10]!.baselineY, pages[0]![15]!.baselineY, pages[1]![0]!.baselineY, pages[1]![10]!.baselineY, pages[1]![15]!.baselineY], [709.3, 649.3, 349.3, 709.3, 649.3, 349.3]);
  });

  for (const height of [0, 40, 200]) it(`clips text overflowing exact DOCX cells (${height} twips, ${route})`, async () => {
    const withText = await convert(document(`<w:tbl>${row("Overflow", height)}</w:tbl>`), route);
    const empty = await convert(document(`<w:tbl>${row("", height).replace(paragraph("Beta"), paragraph(""))}</w:tbl>`), route);
    assert.equal(withText.exitCode, 0, withText.stderr);
    assert.equal(empty.exitCode, 0, empty.stderr);
    const raster = (bytes: Uint8Array) => decodePngImage(PdfDocument.load(bytes).getPage(0).renderToPng({scale: 1}));
    const actual = raster(withText.output), control = raster(empty.output);
    const bottom = 720 - height / 20;
    let outsideDifferences = 0;
    for (let y = 0; y < actual.height; y++) {
      if (actual.height - y >= bottom && actual.height - y <= 720) continue;
      for (let i = y * actual.width * 4; i < (y + 1) * actual.width * 4; i++)
        if (actual.data[i] !== control.data[i]) outsideDifferences++;
    }
    assert.equal(outsideDifferences, 0, "no text outside the exact row");
  });

  for (const height of ["-1", "NaN", "1.5", "1e3", "", "4294967296", "1".repeat(65), 14400]) it(`rejects invalid or unpageable exact rows atomically (${height}, ${route})`, async () => {
    const result = await convert(document(`<w:tbl>${row("Alpha", height)}</w:tbl>`), route);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /row height/);
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves exact row inputs and destination on ${failure}`, async () => {
  const input = document(`<w:tbl>${row("Alpha", 2400)}</w:tbl>`), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommands(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {})[0]!;
    await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

it("preserves each cell's clip after shaped text and restores following paragraph paint", async () => {
  const result = await convert(document(`<w:tbl>${row("Overflow", 40)}${row("Plain", 40)}</w:tbl>${paragraph("After")}`), "soffice");
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(result.output).getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "OverflowBetaPlainBetaAfter");
  for (const glyph of glyphs.slice(0, -5)) {
    assert.ok(glyph.clipPaths?.length, `${glyph.unicode} retains its cell clip after a ligature`);
  }
  assert.equal(page.extractPage({clipText: true}).blocks.flatMap(block => block.lines.flatMap(line => line.words.map(word => word.text))).join(""), "After", "following paragraph remains visible outside the table clips");
});
