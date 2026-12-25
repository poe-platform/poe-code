import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (body: string) => createStoredZipArchive({
  "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'),
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

for (const mode of ["sync", "file"] as const)
it(`inherits body double strike from paragraph and character styles (${mode})`, async t => {
  for (const [name, struck] of [
    ["plain", false], ["direct", true], ["paragraph", true], ["character", true],
    ["paragraph-parent-valid", true], ["character-parent", true],
    ["paragraph-reset", false], ["character-reset", false]
  ] as const) await t.test(name, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-style-double-strike/body-dstrike-inheritance-next-${name}.docx`, import.meta.url)));
    const original = input.slice(), result = await convert(input, mode);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    const pdf = PdfDocument.load(result.output), page = pdf.getPage(0);
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const {glyphs, paths} = page.evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), "Mix Ab12");
    // Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2. Compare painted
    // coverage because body text splits each continuous reference stroke.
    const origins = [90.1, 100.096, 102.76, 108.76, 112.084, 120.076, 126.748, 133.42];
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.ok(Math.abs(glyph.matrix[4] - origins[index]!) < 0.101);
      assert.ok(Math.abs(page.height - glyph.baselineY - 83.25) < 0.001);
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const covering = paths.filter(path => {
        const start = path.segments[0]!, end = path.segments[1]!;
        return "x" in start && "x" in end && start.x <= middle && end.x >= middle;
      });
      assert.equal(covering.length, struck ? 2 : 0, glyph.unicode);
      for (const [stroke, path] of covering.entries()) {
        const start = path.segments[0]!, end = path.segments[1]!;
        assert.ok("y" in start && "y" in end);
        assert.equal(start.y, end.y);
        assert.ok(Math.abs(start.y - glyph.baselineY - [3.5, 2.2][stroke]!) < 0.001);
        assert.equal(path.strokeWidth, 0.4);
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      }
    }
    if (!struck) assert.equal(paths.length, 0);
  });
});

async function convert(input: Uint8Array, mode: "command" | "libreoffice" | "file" | "async" | "sync") {
  const previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
  const fs = createMemoryFuseFileSystem();
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
    : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
    : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode === "libreoffice" ? mode : "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  const memory = mode === "sync" || mode === "async";
  const output = memory ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
  assert.deepEqual(memory ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
  if (result.exitCode) assert.deepEqual(output, previous);
  return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
}

for (const mode of ["libreoffice", "file", "async"] as const) {
  it(`preserves DOCX strikes through the ${mode} wrapper`, async () => {
    const input = document(`<w:p>${run("Single", '<w:strike/>')}${run("Double", '<w:dstrike/><w:u w:val="single"/>')}${run("Plain")}</w:p>` +
      `<w:p><w:pPr><w:bidi/></w:pPr>${run("مرحبا", '<w:dstrike/>')}</w:p>` +
      '<w:p><w:r><w:rPr><w:dstrike/></w:rPr><w:t>Before</w:t><w:br w:type="page"/><w:t>After</w:t></w:r>' + run("Reset") + '</w:p>');
    const actual = await convert(input, mode), expected = await convert(input, "command");
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const pdf = PdfDocument.load(actual.output), reference = PdfDocument.load(expected.output);
    assert.equal(pdf.pageCount, 2);
    assert.equal(reference.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), reference.getPage(page).evaluateDisplayList());
    }
  });
  it(`rejects unsupported DOCX strikes atomically through the ${mode} wrapper`, async () => {
    const result = await convert(document(`<w:p>${run("Target", '<w:dstrike w:val="invalid"/>')}</w:p>`), mode);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("DOCX strikethrough"), result.stderr);
  });
}

for (const mode of ["command", "sync"] as const) {

  it(`renders the double-strike DOCX fixture (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/double-strike.docx", import.meta.url)));
    const result = await convert(input, mode);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), page = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.extractText().trim(), "Double strike marker");
    for (const glyph of page.glyphs.filter(glyph => glyph.unicode.trim())) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const paths = page.paths.filter(path => {
        const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
        return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle &&
          points.every(point => point.y > glyph.baselineY && point.y < glyph.baselineY + glyph.fontSize * 0.4);
      });
      assert.equal(paths.length, 2, glyph.unicode);
    }
  });

  for (const size of [12, 24]) it(`matches WASM double-strike fixture thickness at ${size}pt (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/double-strike-metrics-${size}.docx`, import.meta.url)));
    const result = await convert(input, mode);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), page = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.extractText().trim(), "Typography marker");
    assert.equal(page.paths.length, 2, "two continuous strokes across the words and space");
    for (const path of page.paths) assert.ok(Math.abs(path.strokeWidth - size / 30) < 0.001);
    const first = page.glyphs[0]!, last = page.glyphs.at(-1)!;
    // Decorations do not change the recorded glyph span.
    assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - first.matrix[4] - 104.004 * size / 12) < 0.001);
  });

  for (const size of [12, 24])
  for (const bidi of [false, true]) {
    if (bidi && mode === "sync") continue;
    it(`uses font double-strike thickness at ${size}pt (bidi=${bidi}, ${mode})`, async () => {
      const properties = `<w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/><w:color w:val="FF0000"/><w:u w:val="single" w:color="0000FF"/>`;
      const body = (strike: string) => `<w:p>${bidi ? '<w:pPr><w:bidi/></w:pPr>' : ""}${run("Target", properties + strike)}</w:p>`;
      const result = await convert(document(body("<w:dstrike/>")), mode);
      const control = await convert(document(body("<w:strike/>")), mode);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(control.exitCode, 0, control.stderr);
      const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      const single = PdfDocument.load(control.output).getPage(0).evaluateDisplayList();
      assert.deepEqual(page.glyphs, single.glyphs, "decoration does not change text layout");
      const strikes = page.paths.filter(path => path.strokeColor?.r === 1);
      assert.equal(strikes.length, (bidi ? 6 : 1) * 2);
      for (const path of strikes) assert.ok(Math.abs(path.strokeWidth - size / 30) < 0.001, `stroke width ${path.strokeWidth}`);
      const underlines = page.paths.filter(path => path.strokeColor?.b === 1);
      assert.equal(underlines.length, bidi ? 6 : 1);
      for (const path of [...underlines, ...single.paths.filter(path => path.strokeColor?.b === 1)]) assert.ok(Math.abs(path.strokeWidth - (size === 12 ? 0.6 : 1.3)) < 0.001);
      for (const path of single.paths.filter(path => path.strokeColor?.r === 1)) assert.ok(Math.abs(path.strokeWidth - (size === 12 ? 0.6 : 1.3)) < 0.001);
    });
  }

  for (const strike of ["strike", "dstrike"] as const) {
    const strokes = strike === "dstrike" ? 2 : 1;
    it(`paints only the struck DOCX run (${mode}, ${strike})`, async () => {
      const result = await convert(document(`<w:p>${run("Before ")}${run("Target", `<w:${strike}/>`)}${run(" After")}</w:p>`), mode);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(result.output), display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(pdf.extractText().trim(), "Before Target After");
      assert.equal(display.paths.length, strokes);
      assert.equal(new Set(display.paths.map(path => path.segments[0] && "y" in path.segments[0] ? path.segments[0].y : undefined)).size, strokes);
      for (const path of display.paths) {
        const target = display.glyphs.slice(7, 13);
        assert.ok(path.strokeColor && path.strokeWidth > 0);
        const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
        assert.equal(points.length, 2);
        assert.ok(Math.abs(points[0]!.x - target[0]!.matrix[4]) < 0.001);
        assert.ok(Math.abs(points[1]!.x - display.glyphs[13]!.matrix[4]) < 0.1, "device width stays within one 720dpi unit of the following text");
        assert.ok(points.every(p => p.y > target[0]!.baselineY + 1 && p.y < target[0]!.baselineY + 5));
      }
    });

    it(`preserves mixed strikes, false values, wrapping, heading size and page boundaries (${mode}, ${strike})`, async () => {
      const cases = [
        ["Before ", "", false], ["Target", `<w:${strike}/>`, true], [" After ", "", false],
        ...["0", "false", "off"].map(value => ["Reset ", `<w:${strike} w:val="${value}"/>`, false] as const),
        ...["1", "true", "on"].map(value => ["Enabled ", `<w:b/><w:i/><w:${strike} w:val="${value}"/>`, true] as const),
        ["café wrapped ".repeat(16), `<w:${strike}/><w:i/>`, true], ["Large", `<w:${strike}/><w:sz w:val="48"/>`, true], ["Small", `<w:${strike}/><w:sz w:val="16"/>`, true],
        ["Super", `<w:${strike}/><w:vertAlign w:val="superscript"/>`, true], ["Sub", `<w:${strike}/><w:vertAlign w:val="subscript"/>`, true],
        ["DoubleOff", '<w:dstrike w:val="false"/>', false], ["End", "", false]
      ] as const;
      const result = await convert(document(`<w:p>${cases.map(([text, properties]) => run(text, properties)).join("")}</w:p>` +
        `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("Heading", `<w:${strike}/>`)}${run("Plain")}</w:p>` +
        `<w:p><w:r><w:rPr><w:${strike}/></w:rPr><w:t>PageOne</w:t><w:br w:type="page"/><w:t>PageTwo</w:t></w:r>` + run("Reset") + '</w:p>'), mode);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(result.output);
      assert.equal(pdf.pageCount, 2);
      const expected = [...cases, ["Heading", "", true], ["Plain", "", false], ["PageOnePageTwo", "", true], ["Reset", "", false]] as const;
      const actual = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList()).flatMap(page =>
        page.glyphs.filter(g => g.unicode.trim()).map(g => {
          // Script glyphs can have a wider extraction box than their painted outline.
          const ink = g.outline?.segments.flatMap(segment => "x" in segment ? [segment.x] : []);
          const middle = ink?.length ? (Math.min(...ink) + Math.max(...ink)) / 2 : (g.bbox[0] + g.bbox[2]) / 2;
          const struck = page.paths.filter(path => {
            const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
            return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle &&
              points.every(p => p.y > g.baselineY + g.fontSize * 0.1 && p.y < g.baselineY + g.fontSize * 0.4);
          }).length;
          return [g.unicode, struck];
        }));
      assert.deepEqual(actual, expected.flatMap(([text, , struck]) => Array.from(text).filter(c => c.trim()).map(c => [c, struck ? strokes : 0])));
    });

    it(`keeps strike across spaces alongside underline and color (${mode}, ${strike})`, async () => {
      const result = await convert(document(`<w:p>${run("Before ")}${run("Two Words", `<w:${strike}/><w:u w:val="single"/><w:color w:val="FF0000"/>`)}${run(" After")}</w:p>`), mode);
      assert.equal(result.exitCode, 0, result.stderr);
      const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      const struck = page.paths.filter(path => path.segments.every(s => (s.kind === "move" || s.kind === "line") && s.y > page.glyphs[7]!.baselineY));
      assert.equal(struck.length, strokes, "continuous strikes cover both words and their separator");
      assert.equal(page.paths.length, strokes + 1, "one continuous underline accompanies the strikes");
      for (const glyph of page.glyphs.slice(7, 16)) {
        const middle = (glyph.bbox[0] + glyph.bbox[2]) / 2;
        assert.ok(struck.some(path => {
          const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
          return points[0]!.x <= middle && points[1]!.x >= middle;
        }));
      }
      for (const path of struck) assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    });

  }

  it(`preserves single strike when double strike is off and vice versa (${mode})`, async () => {
    for (const off of ["0", "false", "off"]) {
      const result = await convert(document(`<w:p>${run("Single", `<w:strike/><w:dstrike w:val="${off}"/>`)}${run("Double", `<w:dstrike/><w:strike w:val="${off}"/>`)}${run("After")}</w:p>`), mode);
      assert.equal(result.exitCode, 0, result.stderr);
      const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      assert.equal(page.paths.length, 3);
      for (const [index, glyph] of page.glyphs.entries()) {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        assert.equal(page.paths.filter(path => {
          const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
          return points[0]!.x <= middle && points[1]!.x >= middle;
        }).length, index < 6 ? 1 : index < 12 ? 2 : 0);
      }
    }
  });

  it(`double strike preserves run fonts, size and wrapping (${mode})`, async () => {
    const properties = '<w:b/><w:i/><w:sz w:val="36"/><w:color w:val="FF0000"/>';
    const body = (strike: string) => `<w:p>${run("Before ")}${run("Styled words ".repeat(12), properties + strike)}${run("After")}</w:p>`;
    const result = await convert(document(body("<w:dstrike/>")), mode), control = await convert(document(body("")), mode);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(control.exitCode, 0, control.stderr);
    const glyphs = (output: Uint8Array) => PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(glyph =>
      ({text: glyph.unicode, matrix: glyph.matrix.map(value => Math.round(value * 1000) / 1000), size: glyph.fontSize, font: glyph.fontName, color: glyph.color}));
    assert.deepEqual(glyphs(result.output), glyphs(control.output));
    assert.ok(new Set(glyphs(result.output).map(glyph => glyph.matrix[5])).size > 2);
  });

  if (mode !== "sync") it(`double strike covers shaped Arabic glyphs (${mode})`, async () => {
    const result = await convert(document(`<w:p><w:pPr><w:bidi/></w:pPr>${run("مرحبا", '<w:dstrike/><w:color w:val="FF0000"/>')}${run(" End")}</w:p>`), mode);
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const arabic = page.glyphs.filter(glyph => glyph.fontName.includes("DejaVu"));
    assert.ok(arabic.length > 0);
    assert.equal(page.paths.length, arabic.length * 2);
    for (const glyph of arabic) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const paths = page.paths.filter(path => {
        const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
        return points[0]!.x <= middle && points[1]!.x >= middle;
      });
      assert.equal(paths.length, 2);
      assert.ok(paths.every(path => path.strokeColor?.r === 1 && path.strokeColor.g === 0 && path.strokeColor.b === 0));
    }
  });

  for (const properties of ['<w:strike w:val="invalid"/>', '<w:dstrike w:val="invalid"/>'])
    it(`rejects unsupported DOCX strike atomically: ${properties} (${mode})`, async () => {
      const result = await convert(document(`<w:p>${run("Target", properties)}</w:p>`), mode);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("DOCX strikethrough"), result.stderr);
    });
}

for (const strike of ["strike", "dstrike"] as const)
for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves struck DOCX source and existing PDF on ${failure} (${strike})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("Target", `<w:${strike}/>`)}</w:p>`), previous = encode("existing output");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel struck PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});

for (const mode of ["sync", "file"] as const)
it(`inherits body single strike with style precedence and resets (${mode})`, async () => {
  const style = (id: string, type: string, properties: string, base = "") =>
    `<w:style w:type="${type}" w:styleId="${id}"${id === "Normal" ? ' w:default="1"' : ""}><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
  const cases = [
    ["", "", true],
    ['<w:pStyle w:val="Child"/>', "", true],
    ['<w:pStyle w:val="Selected"/>', "", true],
    ["", '<w:rStyle w:val="Off"/>', false],
    ["", '<w:rStyle w:val="On"/>', false],
    ["", '<w:strike w:val="0"/>', false],
    ["", '<w:strike w:val="false"/>', false],
    ["", '<w:strike w:val="off"/>', false],
    ["", '<w:rStyle w:val="Off"/><w:strike w:val="1"/>', true],
    ['<w:pStyle w:val="Plain"/>', "", false]
  ] as const;
  const input = (inherited: boolean) => createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${
      style("Normal", "paragraph", inherited ? "<w:strike/>" : "") + style("Child", "paragraph", "", "Normal") +
      style("Selected", "paragraph", inherited ? "<w:strike/>" : "", "Plain") + style("Plain", "paragraph", '<w:strike w:val="0"/>') +
      style("Off", "character", "<w:strike/>") + style("On", "character", "<w:strike/>", "Off")}</w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${cases.map(([paragraph, properties, expected]) =>
      `<w:p><w:pPr>${paragraph}</w:pPr>${run("Body words", '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>' + properties + (inherited ? "" : `<w:strike w:val="${Number(expected)}"/>`))}</w:p>`).join("")}</w:body></w:document>`)
  });
  const actual = await convert(input(true), mode), direct = await convert(input(false), mode);
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(direct.exitCode, 0, direct.stderr);
  const pdf = PdfDocument.load(actual.output), control = PdfDocument.load(direct.output);
  assert.equal(pdf.pageCount, control.pageCount);
  const page = pdf.getPage(0).evaluateDisplayList(), expected = control.getPage(0).evaluateDisplayList();
  assert.deepEqual(page.glyphs, expected.glyphs, "inheritance preserves text and layout");
  assert.equal(expected.paths.length, cases.filter(entry => entry[2]).length);
  assert.deepEqual(page.paths, expected.paths, "inherited stroke coverage and font metrics match direct formatting");
});

// Recorded LibreOffice WASM 24.8.8.0 (converter 2.7.2): each supplied
// body-style case is pixel-identical to its plain/single/double control.
for (const mode of ["sync", "file", "command", "async"] as const)
it(`clears inherited body strike on an explicit stronger reset (${mode})`, async t => {
  const controls: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>[] = [];
  for (const name of ["plain", "strike", "dstrike"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-strike-reset/control-${name}.docx`, import.meta.url)));
    const result = await convert(input, mode);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Mix Ab12");
    assert.ok(display.glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    for (const glyph of display.glyphs) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      assert.equal(display.paths.filter(path => {
        const points = path.segments.filter(p => p.kind === "move" || p.kind === "line");
        return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle;
      }).length, controls.length);
    }
    controls.push(display);
  }
  for (const [name, strokes] of [
    ["strike-strike0-direct", 0], ["strike-strike0-character", 0],
    ["strike-strike1-direct", 1], ["strike-strike1-character", 0],
    ["strike-dstrike0-direct", 0], ["strike-dstrike0-character", 0],
    ["strike-dstrike1-direct", 2], ["strike-dstrike1-character", 2],
    ["dstrike-strike0-direct", 0], ["dstrike-strike0-character", 0],
    ["dstrike-strike1-direct", 1], ["dstrike-strike1-character", 1],
    ["dstrike-dstrike0-direct", 0], ["dstrike-dstrike0-character", 0],
    ["dstrike-dstrike1-direct", 2], ["dstrike-dstrike1-character", 2]
  ] as const) {
    if ((mode === "command" || mode === "async") && !name.startsWith("dstrike-strike")) continue;
    await t.test(name, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-strike-reset/${name}.docx`, import.meta.url)));
      const original = input.slice(), result = await convert(input, mode);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(input, original);
      const pdf = PdfDocument.load(result.output);
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.deepEqual(display.glyphs, controls[strokes]!.glyphs, "reset preserves glyphs, sizes and placement");
      assert.deepEqual(display.paths, controls[strokes]!.paths, "strike mode matches the recorded direct control");
    });
  }
});
