import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const face = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}"/>`;
// These advance/wrapping controls use explicit Helvetica defaults and a 504pt
// body width; omitted DOCX defaults are covered in docx-implicit-font.test.ts.
const document = (body: string, styles = `<w:docDefaults><w:rPrDefault><w:rPr>${face("Helvetica")}<w:sz w:val="22"/><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults>`) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document ${namespace}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": encode(`<w:styles ${namespace}>${styles}</w:styles>`)
});

for (const mode of ["command", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const previous = encode("existing PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
    const output = mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  }

  it(`renders the Cambria DOCX fixture with an honestly named serif fallback (${mode})`, async () => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/run-fonts/cambria-font.docx", import.meta.url)));
    const result = await convert(input);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Cambria marker");
    assert.ok(glyphs.every(g => g.fontName?.endsWith("Caladea-Regular")));
    assert.equal(glyphs[0]!.matrix[4], 90.1);
    assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 1);
  });

  it(`matches the WASM Cambria wrap in a 72pt paragraph (${mode})`, async () => {
    const result = await convert(new Uint8Array(readFileSync(new URL("./fixtures/run-fonts/cambria-wrap.docx", import.meta.url))));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join("").trim());
    assert.deepEqual(lines, ["Cambria", "marker"]);
  });

  it(`preserves Caladea glyph advances across mixed Cambria styles (${mode})`, async () => {
    // Independent cros-extra Caladea 1.001 TTF hmtx advances, in its 1000 units/em.
    const cases = [
      ["", "Regular", [562,488,832,547,414,278,488,220,832,488,414,524,488,414]],
      ["<w:b/>", "Bold", [573,535,890,591,461,314,535,220,890,535,461,592,531,461]],
      ["<w:i/>", "Italic", [540,526,799,521,407,271,526,220,799,526,407,497,457,407]],
      ["<w:b/><w:i/>", "BoldItalic", [552,570,866,567,456,302,570,220,866,570,456,538,499,456]]
    ] as const;
    const result = await convert(document(`<w:p>${cases.map(([properties]) => run("Cambria marker", face("Cambria") + properties)).join("")}${run("End", face("Arial"))}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    let x = 54.1, offset = 0;
    for (const [, style, advances] of cases) for (const [index, char] of [..."Cambria marker"].entries()) {
      const glyph = glyphs[offset++]!;
      assert.equal(glyph.unicode, char);
      assert.ok(glyph.fontName?.endsWith(`Caladea-${style}`), glyph.fontName);
      if (index === 0) assert.ok(Math.abs(glyph.matrix[4] - x) < 0.002, `${style}: expected origin ${x}, got ${glyph.matrix[4]}`);
      assert.ok(Math.abs(glyph.advanceWidth - advances[index]! * 11 / 1000) < 0.000001);
      x += advances[index]! * 11 / 1000;
    }
    assert.ok(Math.abs(glyphs[offset]!.matrix[4] - x) < 0.002);
    assert.equal(glyphs[offset]!.fontName, "LiberationSans");
  });

  for (const [name, font] of [["font-mono", "LiberationMono"], ["font-serif", "LiberationSerif"], ["baseline", "Carlito-Regular"], ["control-bold", "Carlito-Bold"], ["control-italic", "Carlito-Italic"]])
    it(`preserves actual glyph fonts in supplied ${name} fixture (${mode})`, async () => {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/run-fonts/${name}.docx`, import.meta.url)));
      const result = await convert(input);
      assert.equal(result.exitCode, 0, result.stderr);
      const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
      assert.deepEqual(glyphs.flatMap(g => Array.from(g.unicode, char => [char, g.fontName?.split("+").at(-1)])), [["Before", "Carlito-Regular"], ["Target", font], ["After", "Carlito-Regular"]].flatMap(([text, name]) => Array.from(text!, char => [char, name])));
    });

  it(`preserves DOCX run families, style variants, resets and real advances (${mode})`, async () => {
    const runs = [
      ["Before ", "", "Helvetica"], ["Target", face("Courier New"), "LiberationMono"], [" After ", "", "Helvetica"],
      ["Serif", face("Times New Roman"), "LiberationSerif", [1139, 909, 682, 569, 682]], ["Bold", face("Courier New") + '<w:b/>', "LiberationMono-Bold"],
      ["Italic", face("Times New Roman") + '<w:i/>', "LiberationSerif-Italic", [682, 569, 1024, 569, 569, 909]], ["Both", face("Courier New") + '<w:b/><w:i/>', "LiberationMono-BoldItalic"],
      ["Reset", face("Times New Roman") + '<w:b w:val="0"/><w:i w:val="false"/>', "LiberationSerif", [1366, 909, 797, 909, 569]],
      ["Sans", face("Arial"), "LiberationSans", [1366, 1139, 1139, 1024]], ["café €", face("Courier New"), "LiberationMono"], ["End", "", "Helvetica"]
    ] as const;
    const result = await convert(document(`<w:p>${runs.map(([text, properties]) => run(text, properties)).join("")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), runs.flatMap(([text, , font]) => Array.from(text, char => [char, font])));
    let x = 54.1, offset = 0;
    // Original Liberation hmtx values use 2048 UPEM. Native PDF glyphs use
    // integer 1000-unit advances; following runs use the fit width rounded to twips.
    for (const [text, , font, units] of runs) {
      let painted = x;
      for (const [index, char] of [...text].entries()) {
        assert.ok(Math.abs(glyphs[offset++]!.matrix[4] - painted) < 0.002, `${font} ${char}: expected x=${painted}, got ${glyphs[offset - 1]!.matrix[4]}`);
        painted += units ? Math.trunc(units[index]! * 1000 / 2048) * 11 / 1000
          : measureStandard14TextWidth(char, font === "Helvetica" ? "Helvetica" : "Courier", 11);
      }
      x = units ? x + Math.round(units.reduce((sum, advance) => sum + advance, 0) * 11 / 2048 * 20) / 20 : painted;
    }
  });

  for (const [name, font] of [["courier", "LiberationMono"], ["times", "LiberationSerif"], ["arial", "LiberationSans"]] as const)
    it(`preserves table run fonts from the WASM ${name} fixture (${mode})`, async () => {
      const result = await convert(new Uint8Array(readFileSync(new URL(`./fixtures/run-fonts/docx-cell-${name}.docx`, import.meta.url))));
      assert.equal(result.exitCode, 0, result.stderr);
      const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
      // Recorded LibreOffice WASM: LiberationMono/Serif/Sans 12pt, then Sans 12pt.
      assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName, g.fontSize]),
        [["Table marker", font], ["Cell control", "LiberationSans"]].flatMap(([text, font]) => Array.from(text!, char => [char, font, 12])));
      if (name === "courier") for (let index = 1; index < 12; index++)
        assert.ok(Math.abs(glyphs[index]!.matrix[4] - glyphs[index - 1]!.matrix[4] - 7.2) < 0.002);
    });

  for (const aligned of [false, true]) it(`preserves mixed table families and sizes (${mode}, aligned=${aligned})`, async () => {
    const runs = [
      ["Mi", "Courier New", "LiberationMono", 12], ["Serif", "Times New Roman", "LiberationSerif", 16],
      ["Sans", "Arial", "LiberationSans", 10], ["Cambria", "Cambria", "Caladea-Regular", 12],
      ["Calibri", "Calibri", "Carlito-Regular", 14], ["Aptos", "Aptos", "NotoSerif-Regular", 12]
    ] as const;
    const result = await convert(document(`<w:tbl><w:tr><w:tc><w:p>${aligned ? '<w:pPr><w:jc w:val="left"/></w:pPr>' : ""}` +
      runs.map(([text, family, , size]) => run(text, face(family) + `<w:sz w:val="${size * 2}"/>`)).join("") +
      `</w:p></w:tc><w:tc><w:p>${run("Control", face("Arial") + '<w:sz w:val="24"/>')}</w:p></w:tc></w:tr></w:tbl>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName?.split("+").at(-1), g.fontSize]),
      [...runs, ["Control", "Arial", "LiberationSans", 12] as const].flatMap(([text, , font, size]) => Array.from(text, char => [char, font, size])));
  });

  for (const aligned of [false, true]) it(`wraps table text with Courier advances (${mode}, aligned=${aligned})`, async () => {
    const result = await convert(document('<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblW w:w="960" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="960"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="960" w:type="dxa"/></w:tcPr><w:p>' +
      (aligned ? '<w:pPr><w:jc w:val="left"/></w:pPr>' : '') + run("iiiiiiiiii", face("Courier New") + '<w:sz w:val="24"/>') + '</w:p></w:tc></w:tr></w:tbl>'));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual([...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join("")), ["iiiii", "iiiii"]);
    assert.ok(glyphs.every(g => g.fontName === "LiberationMono" && g.fontSize === 12));
  });

  it(`inherits document, paragraph and character fonts without leaking overrides (${mode})`, async () => {
    const styles = `<w:docDefaults><w:rPrDefault><w:rPr>${face("Times New Roman")}</w:rPr></w:rPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr>${face("Courier New")}</w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${face("Times New Roman")}</w:rPr></w:style>` +
      '<w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style>' +
      `<w:style w:type="character" w:styleId="Mono"><w:name w:val="Mono"/><w:rPr>${face("Courier New")}</w:rPr></w:style>` +
      '<w:style w:type="character" w:styleId="Inherited"><w:name w:val="Inherited"/><w:basedOn w:val="Mono"/></w:style>';
    const result = await convert(document(`<w:p>${run("Default")}</w:p><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>` +
      run("Before") + run("Target", '<w:rStyle w:val="Inherited"/>') + run("Reset", '<w:rStyle w:val="Inherited"/>' + face("Arial")) + run("After") + '</w:p>', styles));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), [["Default", "LiberationMono"], ["Before", "LiberationSerif"], ["Target", "LiberationMono"], ["Reset", "LiberationSans"], ["After", "LiberationSerif"]].flatMap(([text, font]) => Array.from(text!, char => [char, font])));
    const defaults = await convert(document(`<w:p>${run("Default")}${run("Reset", face("Arial"))}${run("After")}</w:p>`, styles.slice(0, styles.indexOf('<w:style'))));
    assert.equal(defaults.exitCode, 0, defaults.stderr);
    assert.deepEqual(PdfDocument.load(defaults.output).getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontName]), [["Default", "LiberationSerif"], ["Reset", "LiberationSans"], ["After", "LiberationSerif"]].flatMap(([text, font]) => Array.from(text!, char => [char, font])));
  });

  it(`wraps monospace text using its actual width and preserves fonts across pages (${mode})`, async () => {
    const result = await convert(document(`<w:p>${run("i".repeat(100), face("Courier New"))}</w:p><w:p><w:r><w:rPr>${face("Times New Roman")}</w:rPr><w:t>Before</w:t><w:br w:type="page"/><w:t>After</w:t></w:r>${run("Reset")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), first = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 2);
    assert.equal(first.filter(g => g.unicode === "i" && g.baselineY === first[0]!.baselineY).length, 76);
    assert.ok(first.filter(g => g.unicode === "i").every(g => g.fontName === "LiberationMono"));
    assert.deepEqual(pdf.getPage(1).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontName]), [["After", "LiberationSerif"], ["Reset", "Helvetica"]].flatMap(([text, font]) => Array.from(text!, char => [char, font])));
  });

  for (const properties of ['<w:rFonts w:ascii="Unknown Font"/>', '<w:rFonts w:asciiTheme="minorHAnsi"/>', '<w:rFonts w:ascii="Courier New" w:hAnsi="Times New Roman"/>'])
    it(`rejects unsupported font selection atomically: ${properties} (${mode})`, async () => {
      const result = await convert(document(`<w:p>${run(properties.includes("w:hAnsi=") ? "café" : "Target", properties)}</w:p>`));
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("DOCX run font"), result.stderr);
    });
}

for (const family of ["Arial", "Courier New", "Cambria", "Calibri", "Aptos"]) for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves ${family} DOCX and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("Target", face(family))}</w:p>`), previous = encode("existing PDF");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel font PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
