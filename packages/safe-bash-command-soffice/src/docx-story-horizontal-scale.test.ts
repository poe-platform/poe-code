import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-story-horizontal-scale/metrics.json" with {type: "json"};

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
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
// Input document/story/style parts are unchanged; unused Office metadata is omitted.
// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2; no oracle runs in tests.
for (const route of ["command", "async", "sync"] as const) for (const sample of measurements.filter(sample => route === "command" || route === "sync" || sample.name.endsWith("-w-inherited")))
it(`preserves story horizontal scaling ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-horizontal-scale/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  const story = glyphs.filter(g => sample.story === "header" ? g.baselineY > 722 : g.baselineY < 92);

  const body = glyphs.filter(g => !story.includes(g));
  assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  const baselines = [...new Set(body.map(g => g.baselineY))];
  assert.equal(baselines.length, sample.bodyBaselines.length);
  for (const [index, baseline] of baselines.entries())
    assert.ok(Math.abs(792 - baseline - sample.bodyBaselines[index]!) < 0.06, "body paragraph geometry");
  for (const glyph of body) assert.equal(glyph.fontSize, 12);
  // Exporters retain different invisible blanks at automatic line breaks.
  const visible = story.filter(g => g.unicode !== " ");
  const expectedGlyphs = [...sample.text].flatMap((char, index) => char === " " ? [] : [{char, sourceIndex: index, origin: sample.origins[index]!}]);
  assert.equal(visible.map(g => g.unicode).join(""), expectedGlyphs.map(g => g.char).join(""));
  const anchor = visible[0]!, reference = expectedGlyphs[0]!.origin;
  for (const [index, glyph] of visible.entries()) {
    const expected = expectedGlyphs[index]!.origin;
    assert.ok(Math.abs(glyph.fontSize / glyph.matrix[0] - 12) < 0.00001, "vertical font size");
    assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
    assert.ok(Math.abs(glyph.matrix[4] - anchor.matrix[4] - (expected[0]! - reference[0]!)) < 0.25,
      `glyph ${index} x: ${glyph.matrix[4] - anchor.matrix[4]}, expected ${expected[0]! - reference[0]!}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected[1]!) < 0.06, `glyph ${index} baseline: ${792 - glyph.baselineY}, expected ${expected[1]}`);
    const scale = glyph.unicode !== "H" ? 1 : sample.name.endsWith("-50") ? 0.5 : ["-150", "-inherited", "-split", "-wrap"].some(suffix => sample.name.endsWith(suffix)) ? 1.5 : 1;
    assert.deepEqual(glyph.matrix.slice(0, 4), [scale, 0, 0, 1], "glyph width changes independently of height");
    const previous = visible[index - 1], origin = expectedGlyphs[index - 1]?.origin;
    if (glyph.unicode === "H" && previous?.unicode === "H" && origin && expected[1] === origin[1] && expectedGlyphs[index - 1]!.sourceIndex + 1 === expectedGlyphs[index]!.sourceIndex)
      assert.ok(Math.abs(glyph.matrix[4] - previous.matrix[4] - expected[0]! + origin[0]!) < 0.02, "adjacent character advance");
  }
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`horizontally scaled stories preserve source and output on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-horizontal-scale/character-metrics-expanded-header-w-inherited.docx", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel horizontally scaled story");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
for (const route of ["command", "sync"] as const) for (const source of ["defaults", "paragraph", "character", "reset"] as const)
it(`keeps adjacent story scale scopes distinct with ${source} inheritance (${route})`, async () => {
  const paragraph = `<w:p><w:pPr><w:pStyle w:val="Paragraph"/></w:pPr>
    <w:r><w:rPr>${source === "character" || source === "reset" ? '<w:rStyle w:val="Child"/>' : ""}${source === "reset" ? '<w:w w:val="100"/>' : ""}</w:rPr><w:t>HH</w:t></w:r>
    <w:r><w:rPr><w:w w:val="100"/></w:rPr><w:t>HH</w:t></w:r></w:p>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`,
    "word/header.xml": `<w:hdr xmlns:w="${namespace}">${paragraph}</w:hdr>`,
    "word/footer.xml": `<w:ftr xmlns:w="${namespace}">${paragraph}</w:ftr>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${source === "defaults" ? '<w:w w:val="150"/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:w w:val="150"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Paragraph">${source === "paragraph" ? '<w:basedOn w:val="Base"/>' : ""}</w:style>
      <w:style w:type="character" w:styleId="Expanded"><w:name w:val="Expanded"/><w:rPr><w:w w:val="150"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Expanded"/></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const glyphs = (await convert(input, route)).filter(g => g.unicode === "H");
  assert.equal(glyphs.length, 8);
  for (const start of [0, 4]) {
    const story = glyphs.slice(start, start + 4), scale = source === "reset" ? 1 : 1.5;
    assert.deepEqual(story.map(g => g.matrix[0]), [scale, scale, 1, 1]);
    assert.ok(story.every(g => g.matrix[3] === 1 && g.fontSize / g.matrix[0] === 12 && g.baselineY === story[0]!.baselineY));
    // Native LibreOffice completes the reset portion at 17.35pt; the
    // individual H still uses its integer PDF width of 8.664pt.
    const origins = source === "reset" ? [0, 8.664, 17.35, 26.014] : [0, 12.996, 25.992, 34.656];
    for (let index = 1; index < 4; index++)
      assert.ok(Math.abs(story[index]!.matrix[4] - story[0]!.matrix[4] - origins[index]!) < 0.001);
  }
});
