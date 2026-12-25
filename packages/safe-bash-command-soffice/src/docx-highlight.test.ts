import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, type PdfEvaluatedPath } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (body: string) => createStoredZipArchive({
  "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'),
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
const yellow = '<w:highlight w:val="yellow"/>';

function bounds(path: PdfEvaluatedPath) {
  const points = path.segments.flatMap(segment => segment.kind === "rect" ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]]
    : segment.kind === "move" || segment.kind === "line" ? [[segment.x, segment.y]] : []);
  return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
}

for (const mode of ["command", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    const output = mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  }

  for (const table of [false, true]) for (const wrapped of [false, true]) it(`paints only highlighted display areas, including spaces and resets (table=${table}, wrapped=${wrapped}, ${mode})`, async () => {
    const target = wrapped ? "café Target ".repeat(24).trim() : "Target";
    const runs = [["Before ", ""], [target, yellow], [" None", '<w:highlight w:val="none"/>'], [" Again", yellow + "<w:b/><w:i/>"], [" After", ""]] as const;
    const body = `<w:p>${runs.map(([text, properties]) => run(text, properties)).join("")}</w:p>`;
    const next = `<w:p>${run("Next paragraph")}</w:p>`;
    const result = await convert(document(table ? `<w:tbl><w:tr><w:tc>${body}</w:tc><w:tc>${next}</w:tc></w:tr></w:tbl>` : body + next));
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const backgrounds = page.paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 1 && path.fillColor.b === 0).map(path => {
      assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
      return bounds(path);
    });
    assert.ok(backgrounds.length > 0, "PDF must contain yellow background paint");
    // Upright and italic portions can have different background edges on one line.
    const highlightedBaselines = page.glyphs.filter(glyph => backgrounds.some(rect => {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2;
      return x > rect[0]! && x < rect[2]! && glyph.baselineY > rect[1]! && glyph.baselineY < rect[3]!;
    })).map(glyph => glyph.baselineY);
    assert.equal(new Set(highlightedBaselines).size > 1, wrapped, "backgrounds wrap with their text");
    const expected = [...runs.flatMap(([text, properties]) => Array.from(text).filter(c => c.trim()).map(c => [c, properties.includes(yellow)])),
      ...Array.from("Nextparagraph").map(c => [c, false])];
    const glyphs = page.glyphs.filter(glyph => glyph.unicode.trim());
    assert.deepEqual(glyphs.map(g => g.unicode), expected.map(([c]) => c));
    for (const [index, glyph] of glyphs.entries()) {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY + glyph.fontSize / 3;
      const behind = backgrounds.filter(rect => x > rect[0]! && x < rect[2]! && y > rect[1]! && y < rect[3]!);
      assert.equal(behind.length, expected[index]![1] ? 1 : 0, `background behind ${glyph.unicode} at ${x}, ${y}`);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0}, "highlight must not change glyph color");
    }
    // Every painted rectangle stays on one line and is followed by readable text.
    for (const path of page.paths.filter(path => path.fillColor)) {
      const rect = bounds(path);
      assert.ok(rect[2]! > rect[0]! && rect[3]! > rect[1]!);
      const operation = page.operations!.findIndex(op => op.kind === "path" && op.value === path);
      assert.ok(page.operations!.slice(operation + 1).some(op => op.kind === "glyph"), "background is painted before text");
    }
    if (wrapped) {
      const spaces = page.glyphs.filter((g, i) => g.unicode === " " && page.glyphs[i - 1]?.unicode === "é");
      assert.ok(spaces.length > 0);
      for (const glyph of spaces) assert.ok(backgrounds.some(rect => glyph.matrix[4] + glyph.advanceWidth / 2 > rect[0]! && glyph.matrix[4] + glyph.advanceWidth / 2 < rect[2]! && glyph.baselineY > rect[1]! && glyph.baselineY < rect[3]!), "spaces inside the highlighted run are painted");
    }
  });

  // Recorded LibreOffice WASM 24.8.8 table controls, relative to the text
  // baseline in PDF coordinates; table/page offsets intentionally cancel out.
  for (const [family, above, below] of [["Arial", 11.25, 2.5], ["Courier New", 10, 3.55], ["Times New Roman", 11.2, 2.55]] as const)
    for (const wrapped of [false, true]) it(`uses ${family} highlight metrics on each table line (wrapped=${wrapped}, ${mode})`, async () => {
      const properties = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="24"/>`;
      const target = wrapped ? "Table marker ".repeat(20).trim() : "Table marker";
      const result = await convert(document(`<w:tbl><w:tr><w:tc><w:p>${run("Before ", properties)}${run(target, properties + yellow)}${run(" After", properties)}</w:p></w:tc><w:tc><w:p>${run("Cell control", properties)}</w:p></w:tc></w:tr></w:tbl>`));
      assert.equal(result.exitCode, 0, result.stderr);
      const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      const rectangles = display.paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 1 && p.fillColor.b === 0).map(bounds);
      assert.ok(rectangles.length > 0);
      assert.equal(new Set(rectangles.map(rect => rect[1])).size > 1, wrapped);
      const marked = display.glyphs.filter(g => rectangles.some(rect => g.matrix[4] + g.advanceWidth / 2 > rect[0]! && g.matrix[4] + g.advanceWidth / 2 < rect[2]! && g.baselineY > rect[1]! && g.baselineY < rect[3]!));
      assert.equal(marked.map(g => g.unicode).join("").split(" ").join(""), target.split(" ").join(""));
      assert.equal(display.glyphs.map(g => g.unicode).join("").split(" ").join(""), `Before${target.split(" ").join("")}AfterCellcontrol`);
      for (const rect of rectangles) {
        const glyphs = marked.filter(g => g.matrix[4] + g.advanceWidth / 2 > rect[0]! && g.matrix[4] + g.advanceWidth / 2 < rect[2]! && g.baselineY > rect[1]! && g.baselineY < rect[3]!);
        assert.ok(glyphs.length > 0);
        const first = glyphs[0]!, last = glyphs.at(-1)!;
        assert.ok(Math.abs(rect[3]! - first.baselineY - above) < 0.001, `expected ${above}pt above ${family} baseline, got ${rect[3]! - first.baselineY}`);
        assert.ok(Math.abs(first.baselineY - rect[1]! - below) < 0.001, `expected ${below}pt below ${family} baseline, got ${first.baselineY - rect[1]!}`);
        assert.ok(Math.abs(rect[0]! - first.matrix[4] + 0.1) < 0.001, `left ${rect[0]} vs ${first.matrix[4]}`);
        // Portion widths and positioned glyphs round separately; PDF glyph advances
        // retain font precision. Their endpoints stay within four twips.
        assert.ok(Math.abs(rect[2]! - last.matrix[4] - last.advanceWidth) < 0.2, `right ${rect[2]} vs ${last.matrix[4] + last.advanceWidth}`);
        assert.ok(glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
      }
    });

  it(`continues a highlighted run across a page break and resets afterward (${mode})`, async () => {
    const result = await convert(document(`<w:p><w:r><w:rPr>${yellow}</w:rPr><w:t>Before</w:t><w:br w:type="page"/><w:t>After</w:t></w:r>${run("Reset")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    for (const index of [0, 1]) {
      const display = pdf.getPage(index).evaluateDisplayList(), rects = display.paths.map(bounds);
      assert.ok(rects.length > 0);
      const text = display.glyphs.filter(g => rects.some(r => g.matrix[4] + g.advanceWidth / 2 > r[0]! && g.matrix[4] + g.advanceWidth / 2 < r[2]!)).map(g => g.unicode).join("");
      assert.equal(text, index ? "After" : "Before");
    }
  });

  it(`retains full text-portion backgrounds behind raised text and its decorations (${mode})`, async () => {
    const properties = yellow + '<w:sz w:val="40"/><w:vertAlign w:val="superscript"/><w:b/><w:u w:val="single"/><w:strike/><w:color w:val="FF0000"/>';
    const result = await convert(document(`<w:p>${run("Before")}${run("Target", properties)}${run("After")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const fills = display.paths.filter(p => p.fillColor), strokes = display.paths.filter(p => p.strokeColor);
    assert.equal(fills.length, 1);
    const target = display.glyphs.filter(g => g.color.r === 1);
    assert.equal(target.map(g => g.unicode).join(""), "Target");
    const decorations = strokes.map(bounds), levels = [...new Set(decorations.map(line => line[1]!))].sort((a, b) => a - b);
    assert.equal(levels.length, 2, "underline and strike remain visible");
    assert.ok(levels[0]! < target[0]!.baselineY && levels[1]! > target[0]!.baselineY);
    // Script positioning can split the strokes per glyph; both bands must stay continuous.
    for (const level of levels) {
      let right = target[0]!.matrix[4];
      for (const line of decorations.filter(line => line[1] === level).sort((a, b) => a[0]! - b[0]!)) {
        assert.equal(line[3], level, "decoration stays horizontal");
        assert.ok(Math.abs(line[0]! - right) < 0.00001, `decoration ${line[0]} vs ${right}`);
        right = line[2]!;
      }
      // The portion width and following glyph origin round independently to twips.
      assert.ok(Math.abs(right - display.glyphs[12]!.matrix[4]) < 0.05001, `decoration end ${right} vs ${display.glyphs[12]!.matrix[4]}`);
    }
    // Writer's 58% superscript size makes 20pt text 11.6pt; decoration uses that size.
    assert.ok(target.every(g => g.fontSize === 11.6 && g.fontName === "LiberationSans-Bold"));
    const rect = bounds(fills[0]!);
    assert.ok(Math.abs(rect[0]! - (target[0]!.matrix[4] - 0.1)) < 0.00001);
    assert.ok(Math.abs(rect[2]! - (display.glyphs[12]!.matrix[4] - 0.1)) < 0.05001, "highlight ends within one twip of the following unhighlighted run");
    const baseline = await convert(document(`<w:p>${run("Before")}${run("Target", properties.replace('<w:vertAlign w:val="superscript"/>', ""))}${run("After")}</w:p>`));
    assert.equal(baseline.exitCode, 0, baseline.stderr);
    const control = PdfDocument.load(baseline.output).getPage(0).evaluateDisplayList();
    const full = bounds(control.paths.find(p => p.fillColor)!);
    // Background metrics retain the original 20pt portion and the paragraph baseline.
    for (const edge of [1, 3]) assert.ok(Math.abs(rect[edge]! - display.glyphs[0]!.baselineY - (full[edge]! - control.glyphs[0]!.baselineY)) < 0.00001);
  });

  for (const alignment of ["superscript", "subscript"]) it(`keeps highlighted spaces on the ${alignment} baseline (${mode})`, async () => {
    const properties = yellow + `<w:sz w:val="40"/><w:vertAlign w:val="${alignment}"/>`;
    const result = await convert(document(`<w:p>${run("Target words", properties)}${run("After")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const target = display.glyphs.slice(0, -5), rectangles = display.paths.filter(path => path.fillColor).map(bounds);
    assert.equal(target.map(glyph => glyph.unicode).join(""), "Target words");
    assert.ok(target.every(glyph => glyph.baselineY === target[0]!.baselineY));
    assert.equal(new Set(rectangles.map(rect => rect[1])).size, 1, "space background shares the text bottom");
    assert.equal(new Set(rectangles.map(rect => rect[3])).size, 1, "space background shares the text top");
    const space = target.find(glyph => glyph.unicode === " ")!, x = space.matrix[4] + space.advanceWidth / 2;
    assert.ok(rectangles.some(rect => x > rect[0]! && x < rect[2]! && space.baselineY > rect[1]! && space.baselineY < rect[3]!));
  });

  it(`paints the supplied table highlight at its rendered run (${mode})`, async () => {
    const result = await convert(new Uint8Array(readFileSync(new URL("./fixtures/docx-cell-highlight.docx", import.meta.url))));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const backgrounds = display.paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 1 && p.fillColor.b === 0).map(bounds);
    assert.equal(backgrounds.length, 1);
    const rect = backgrounds[0]!;
    const painted = display.glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > rect[0]! && g.matrix[4] + g.advanceWidth / 2 < rect[2]! && g.baselineY > rect[1]! && g.baselineY < rect[3]!);
    assert.equal(painted.map(g => g.unicode).join(""), "Table marker");
    assert.ok(painted.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    assert.ok(Math.abs(rect[0]! - painted[0]!.matrix[4] + 0.1) < 0.001);
    const last = painted.at(-1)!;
    assert.ok(Math.abs(rect[2]! - last.matrix[4] - last.advanceWidth) < 0.15, `right ${rect[2]} vs ${last.matrix[4] + last.advanceWidth}`);
    assert.ok(Math.abs(rect[3]! - painted[0]!.baselineY - 11.25) < 0.001);
    assert.ok(Math.abs(painted[0]!.baselineY - rect[1]! - 2.5) < 0.001);
  });

  for (const value of [undefined, "invalid", "#FFFF00", "toString"])
    it(`rejects unsupported highlight ${value} without replacing output (${mode})`, async () => {
      const result = await convert(document(`<w:p>${run("Target", value === undefined ? "<w:highlight/>" : `<w:highlight w:val="${value}"/>`)}</w:p>`));
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("DOCX") && result.stderr.includes("highlight"), result.stderr);
    });
}

for (const mode of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves highlighted source and existing PDF on ${failure} (${mode})`, async t => {
  let largestRead = 0, largestWrite = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); return write.call(this, position, bytes);
  });
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("Target", '<w:highlight w:val="darkBlue"/>')}</w:p>`), previous = encode("existing output");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel highlighted PDF");
  const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
  const args = ["--convert-to", "pdf", "/doc.docx"], filesystem = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) { controller.abort(reason); return fs.publish!(...args); }};
  const io = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
  await assert.rejects(async () => mode === "file" ? runSofficeFileCli(args, {filesystem, limits, ...io})
    : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), stdin: toByteSource(""), ...io}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.ok(largestRead <= 16384);
  assert.ok(largestWrite <= 16384);
  await fs.destroy();
});
