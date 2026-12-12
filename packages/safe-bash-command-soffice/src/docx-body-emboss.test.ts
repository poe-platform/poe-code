import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-body-emboss/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route, tagged = false) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", tagged ? 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"true"}}' : "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}
const input = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-body-emboss/run-effects-next-body-emboss-${name}.docx`, import.meta.url)));

// Recorded from LibreOffice WASM 24.8.8.0.0, converter 2.7.2. Reference paint
// duplicates glyphs; the exported PDF must retain just one semantic text copy.
for (const sample of measurements) it(`matches recorded body emboss paint: ${sample.name}`, async () => {
  const pdf = await convert(await input(sample.name), "command"), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before HAMBURG AfterSecond body paragraph.");
  const enabled = !["plain", "off", "reset"].includes(sample.name);
  const expected = sample.glyphs.filter((_, i) => !enabled || i < 7 || i >= 14);
  assert.equal(display.paths.length, enabled ? 7 : 0, "emboss relief is painted as outlines");
  for (const [i, glyph] of display.glyphs.entries()) {
    const reference = expected[i]!;
    assert.equal(glyph.unicode, reference.char);
    assert.equal(glyph.fontName.replaceAll("-", ""), reference.font.replaceAll("-", ""));
    assert.equal(glyph.fontSize, reference.size);
    for (const [channel, value] of Object.values(glyph.color).entries()) assert.ok(Math.abs(value - reference.color[channel]!) < 0.00001);
    assert.ok(Math.abs(glyph.matrix[4] - reference.origin[0]!) < 0.3, `glyph ${i} x`);
    assert.ok(Math.abs(page.height - glyph.baselineY - reference.origin[1]!) < 0.06, `glyph ${i} baseline`);
  }
  if (enabled) {
    const relief = sample.glyphs[7]!, main = sample.glyphs[14]!;
    assert.ok(Math.abs(relief.origin[0]! - main.origin[0]! - 0.3) < 0.001);
    assert.ok(Math.abs(relief.origin[1]! - main.origin[1]! - 0.3) < 0.001);
    for (const path of display.paths) for (const [channel, value] of Object.values(path.fillColor!).entries()) assert.ok(Math.abs(value - relief.color[channel]!) < 0.00001);
    const painted = display.operations!.flatMap(op => op.kind === "path" ? [op.value] : op.kind === "glyph" && op.value.outline ? [op.value.outline] : []);
    for (const path of display.paths) {
      const foreground = painted.find(candidate => candidate !== path && candidate.segments.length === path.segments.length &&
        candidate.segments.every((point, index) => {
          const reliefPoint = path.segments[index]!;
          return point.kind === reliefPoint.kind && (!("x" in point) || "x" in reliefPoint &&
            Math.abs(reliefPoint.x - point.x - 0.3) < 0.00001 && Math.abs(reliefPoint.y - point.y + 0.3) < 0.00001);
        }));
      assert.ok(foreground, "relief exactly follows the main glyph outline at +0.3/-0.3pt");
      assert.ok(painted.indexOf(path) < painted.indexOf(foreground), "relief is behind foreground");
    }
  }
});
for (const route of ["file", "async", "sync"] as const) it(`preserves embossed paint and one text copy (${route}, tagged)`, async () => {
  const pdf = await convert(await input("direct"), route, true), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.paths.length, 7);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before HAMBURG AfterSecond body paragraph.");
  assert.deepEqual(display.glyphs[7]!.color, {r: 1, g: 1, b: 1});
});

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(body: string, styles = "") {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}">${styles}</w:styles>`)});
}
for (const route of ["command", "sync"] as const) for (const source of ["defaults", "paragraph", "character", "reset", "toggle"])
it(`resolves emboss ${source} (${route})`, async () => {
  const styles = `<w:docDefaults><w:rPrDefault><w:rPr>${source === "defaults" ? "<w:emboss/>" : ""}</w:rPr></w:rPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:emboss/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Paragraph">${source === "paragraph" ? '<w:basedOn w:val="Base"/>' : ""}</w:style>
    <w:style w:type="character" w:styleId="Raised"><w:rPr><w:emboss/></w:rPr></w:style>
    <w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Raised"/>${source === "toggle" ? "<w:rPr><w:emboss/></w:rPr>" : ""}</w:style>`;
  const body = `<w:p><w:pPr><w:pStyle w:val="Paragraph"/></w:pPr>${run("H", ["character", "reset", "toggle"].includes(source) ? '<w:rStyle w:val="Child"/>' + (source === "reset" ? '<w:emboss w:val="0"/>' : "") : "")}${run("H", '<w:emboss w:val="off"/>')}</w:p>`;
  const display = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "HH");
  assert.equal(display.paths.length, ["reset", "toggle"].includes(source) ? 0 : 1);
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps source and existing output on emboss ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = await input("direct"), previous = new TextEncoder().encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() {if (failure === "cancellation") setTimeout(() => controller.abort(), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}});
    await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const route of ["command", "sync"] as const) it(`keeps emboss geometry across wrapping, scale and baseline shifts (${route})`, async () => {
  const format = '<w:rFonts w:ascii="Arial"/><w:sz w:val="32"/><w:w w:val="150"/><w:spacing w:val="20"/><w:color w:val="CC0000"/>';
  const body = (effect: string) => `<w:p>${run("Before ")}${run("Hamburg words ".repeat(3), format + effect)}${run("Super", format + effect + '<w:vertAlign w:val="superscript"/>')}${run(" After")}</w:p><w:p>${run("Following paragraph")}</w:p><w:sectPr><w:pgSz w:w="4000" w:h="16000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr>`;
  const embossed = (await convert(document(body("<w:emboss/>")), route)).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body("")), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(embossed.glyphs, plain.glyphs, "emboss does not alter authored color, text or glyph geometry");
  assert.ok(new Set(embossed.glyphs.map(g => g.baselineY)).size > 3);
  assert.ok(embossed.paths.length > 30);
});

it("paints shaped body emboss once per resolved glyph", async () => {
  const body = (effect: string) => `<w:p><w:pPr><w:bidi/></w:pPr>${run("HAMBURG", '<w:rFonts w:ascii="Arial"/><w:color w:val="000000"/>' + effect)}</w:p>`;
  const embossed = (await convert(document(body("<w:emboss/>")), "command")).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body("")), "command")).getPage(0).evaluateDisplayList();
  assert.equal(embossed.paths.length, 7);
  assert.deepEqual(embossed.glyphs.map(g => ({text: g.unicode, matrix: g.matrix, font: g.fontName, size: g.fontSize, outline: g.outline?.segments})), plain.glyphs.map(g => ({text: g.unicode, matrix: g.matrix, font: g.fontName, size: g.fontSize, outline: g.outline?.segments})));
  assert.ok(embossed.glyphs.every(g => g.color.r === 1 && g.color.g === 1 && g.color.b === 1));
});

for (const route of ["command", "sync"] as const) it(`gives emboss precedence over shadow and outline (${route})`, async () => {
  const body = (properties: string) => `<w:p>${run("HAMBURG", '<w:rFonts w:ascii="Arial"/><w:color w:val="000000"/><w:emboss/>' + properties)}</w:p>`;
  const control = (await convert(document(body("")), route)).getPage(0).evaluateDisplayList();
  const combined = (await convert(document(body("<w:shadow/><w:outline/>")), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(combined, control);
});

for (const route of ["command", "sync"] as const) it(`keeps emphasis marks independent of embossed text (${route})`, async () => {
  const body = (effect: string) => `<w:p>${run("HH", '<w:rFonts w:ascii="Arial"/><w:color w:val="CC0000"/><w:em w:val="dot"/>' + effect)}</w:p>`;
  const plain = (await convert(document(body("")), route)).getPage(0).evaluateDisplayList();
  const embossed = (await convert(document(body("<w:emboss/>")), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(embossed.glyphs, plain.glyphs);
  assert.equal(plain.paths.length, 2);
  assert.equal(embossed.paths.length, 4);
});
