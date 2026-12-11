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
const document = (body: string, styles = "") => createStoredZipArchive({
  "word/document.xml": encode(`<w:document ${namespace}><w:body>${body}</w:body></w:document>`),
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
    assert.ok(glyphs.every(g => g.fontName === "Times-Roman"));
    assert.equal(glyphs[0]!.matrix[4], 90);
    assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 1);
  });

  for (const [properties, font] of [["", "Times-Roman"], ["<w:b/>", "Times-Bold"], ["<w:i/>", "Times-Italic"], ["<w:b/><w:i/>", "Times-BoldItalic"]] as const)
    it(`uses stable serif metrics for Cambria ${font} wrapping (${mode})`, async () => {
      const text = "Cambria marker café ".repeat(20);
      const cambria = await convert(document(`<w:p>${run(text, face("Cambria") + properties)}</w:p>`));
      const times = await convert(document(`<w:p>${run(text, face("Times New Roman") + properties)}</w:p>`));
      assert.equal(cambria.exitCode, 0, cambria.stderr);
      assert.equal(times.exitCode, 0, times.stderr);
      const pdf = PdfDocument.load(cambria.output), control = PdfDocument.load(times.output);
      assert.equal(pdf.pageCount, control.pageCount);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1);
      assert.ok(glyphs.every(g => g.fontName === font));
      for (let page = 0; page < pdf.pageCount; page++)
        assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), control.getPage(page).evaluateDisplayList());
    });

  for (const [name, font] of [["font-mono", "Courier"], ["font-serif", "Times-Roman"], ["baseline", "Helvetica"], ["control-bold", "Helvetica-Bold"], ["control-italic", "Helvetica-Oblique"]])
    it(`preserves actual glyph fonts in supplied ${name} fixture (${mode})`, async () => {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/run-fonts/${name}.docx`, import.meta.url)));
      const result = await convert(input);
      assert.equal(result.exitCode, 0, result.stderr);
      const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
      assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), [["Before", "Helvetica"], ["Target", font], ["After", "Helvetica"]].flatMap(([text, name]) => Array.from(text!, char => [char, name])));
    });

  it(`preserves DOCX run families, style variants, resets and real advances (${mode})`, async () => {
    const runs = [
      ["Before ", "", "Helvetica"], ["Target", face("Courier New"), "Courier"], [" After ", "", "Helvetica"],
      ["Serif", face("Times New Roman"), "Times-Roman"], ["Bold", face("Courier New") + '<w:b/>', "Courier-Bold"],
      ["Italic", face("Times New Roman") + '<w:i/>', "Times-Italic"], ["Both", face("Courier New") + '<w:b/><w:i/>', "Courier-BoldOblique"],
      ["Reset", face("Times New Roman") + '<w:b w:val="0"/><w:i w:val="false"/>', "Times-Roman"],
      ["Sans", face("Arial"), "Helvetica"], ["café €", face("Courier New"), "Courier"], ["End", "", "Helvetica"]
    ] as const;
    const result = await convert(document(`<w:p>${runs.map(([text, properties]) => run(text, properties)).join("")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), runs.flatMap(([text, , font]) => Array.from(text, char => [char, font])));
    let x = 54, offset = 0;
    for (const [text, , font] of runs) {
      for (const char of text) {
        assert.ok(Math.abs(glyphs[offset++]!.matrix[4] - x) < 0.002, `${font} ${char}: expected x=${x}`);
        x += measureStandard14TextWidth(char, font, 11);
      }
    }
  });

  it(`inherits document, paragraph and character fonts without leaking overrides (${mode})`, async () => {
    const styles = `<w:docDefaults><w:rPrDefault><w:rPr>${face("Times New Roman")}</w:rPr></w:rPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr>${face("Courier New")}</w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Base"><w:rPr>${face("Times New Roman")}</w:rPr></w:style>` +
      '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>' +
      `<w:style w:type="character" w:styleId="Mono"><w:rPr>${face("Courier New")}</w:rPr></w:style>` +
      '<w:style w:type="character" w:styleId="Inherited"><w:basedOn w:val="Mono"/></w:style>';
    const result = await convert(document(`<w:p>${run("Default")}</w:p><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>` +
      run("Before") + run("Target", '<w:rStyle w:val="Inherited"/>') + run("Reset", '<w:rStyle w:val="Inherited"/>' + face("Arial")) + run("After") + '</w:p>', styles));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), [["Default", "Courier"], ["Before", "Times-Roman"], ["Target", "Courier"], ["Reset", "Helvetica"], ["After", "Times-Roman"]].flatMap(([text, font]) => Array.from(text!, char => [char, font])));
    const defaults = await convert(document(`<w:p>${run("Default")}${run("Reset", face("Arial"))}${run("After")}</w:p>`, styles.slice(0, styles.indexOf('<w:style'))));
    assert.equal(defaults.exitCode, 0, defaults.stderr);
    assert.deepEqual(PdfDocument.load(defaults.output).getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontName]), [["Default", "Times-Roman"], ["Reset", "Helvetica"], ["After", "Times-Roman"]].flatMap(([text, font]) => Array.from(text!, char => [char, font])));
  });

  it(`wraps monospace text using its actual width and preserves fonts across pages (${mode})`, async () => {
    const result = await convert(document(`<w:p>${run("i".repeat(100), face("Courier New"))}</w:p><w:p><w:r><w:rPr>${face("Times New Roman")}</w:rPr><w:t>Before</w:t><w:br w:type="page"/><w:t>After</w:t></w:r>${run("Reset")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), first = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 2);
    assert.equal(first.filter(g => g.unicode === "i" && g.baselineY === first[0]!.baselineY).length, 76);
    assert.ok(first.filter(g => g.unicode === "i").every(g => g.fontName === "Courier"));
    assert.deepEqual(pdf.getPage(1).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontName]), [["After", "Times-Roman"], ["Reset", "Helvetica"]].flatMap(([text, font]) => Array.from(text!, char => [char, font])));
  });

  for (const properties of ['<w:rFonts w:ascii="Unknown Font"/>', '<w:rFonts w:asciiTheme="minorHAnsi"/>', '<w:rFonts w:ascii="Courier New" w:hAnsi="Times New Roman"/>'])
    it(`rejects unsupported font selection atomically: ${properties} (${mode})`, async () => {
      const result = await convert(document(`<w:p>${run("Target", properties)}</w:p>`));
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("DOCX run font"), result.stderr);
    });
}

for (const family of ["Courier New", "Cambria"]) for (const failure of ["input limit", "output limit", "cancel"] as const)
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
