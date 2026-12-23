import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-story-position/metrics.json" with {type: "json"};
import footerMeasurements from "./fixtures/docx-story-position/footer-zero-spacing.json" with {type: "json"};
import headerMeasurements from "./fixtures/docx-story-position/header-zero-spacing.json" with {type: "json"};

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
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1); no runtime oracle.
// Original document/story/style parts are retained; unused Office metadata is omitted.
// Command and sync cover both renderers; async retains signed/zero-position wrapper controls.
for (const route of ["command", "async", "sync"] as const)
for (const sample of [...measurements, ...footerMeasurements].filter(sample => route === "command" || route === "sync" || [
  "position-context-next-header-arial-12--6",
  "position-context-next-footer-arial-24-6",
  "position-footer-zero-footer-arial-24-0"
].includes(sample.name)))
it(`DOCX story position matches ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-position/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  const story = glyphs.filter(g => sample.story === "header" ? g.baselineY > 722 : g.baselineY < 92);
  assert.equal(story.map(g => g.unicode).join(""), "Before X After");
  const before = story[0]!, shifted = story[7]!, after = story[9]!;
  close(shifted.baselineY - before.baselineY, sample.rise, "relative baseline");
  close(shifted.fontSize, sample.size, "painted size");
  assert.equal(shifted.fontName.replaceAll("-", ""), sample.font);
  close(after.baselineY, before.baselineY, "following run");
  close(792 - before.baselineY, sample.baseline, `${sample.story} baseline`, 0.051);
  assert.equal(glyphs.filter(g => !story.includes(g)).map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
});

// Reduced top margins expose the header's occupied lower edge. The recorded
// body baselines cover both the following paragraph and subsequent content.
for (const route of ["command", "async", "sync"] as const)
for (const sample of route === "command" ? headerMeasurements : headerMeasurements.filter(sample => sample.name.startsWith("position-header-zero-header-arial-24-")))
it(`reserves full header position bounds for ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-position/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  const story = glyphs.filter(g => 792 - g.baselineY < (sample.baseline + sample.bodyBaseline) / 2);
  const body = glyphs.filter(g => !story.includes(g));
  assert.equal(story.map(g => g.unicode).join(""), "Before X After");
  assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  close(story[7]!.baselineY - story[0]!.baselineY, sample.rise, "relative header baseline");
  close(story[7]!.fontSize, sample.size, "painted size");
  assert.equal(story[7]!.fontName.replaceAll("-", ""), sample.font);
  close(792 - story[0]!.baselineY, sample.baseline, "header baseline", 0.051);
  close(story[9]!.baselineY, story[0]!.baselineY, "following header run");
  close(792 - body[0]!.baselineY, sample.bodyBaseline, "body baseline", 0.051);
  close(792 - body[14]!.baselineY, sample.nextBaseline, "following body paragraph", 0.051);
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function storyInput(kind: string, position: number | undefined, table = false, scripts = false) {
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const offset = position === undefined ? "" : `<w:position w:val="${position}"/>`;
  const first = `<w:p>${run("A")}${run("X", offset)}${run("B", '<w:position w:val="0"/>')}${scripts ? run("U", '<w:vertAlign w:val="superscript"/>') + run("D", '<w:vertAlign w:val="subscript"/>') : ""}</w:p>`;
  const next = `<w:p>${run("Next")}</w:p>`;
  const row = (text: string) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${text}</w:tc></w:tr>`;
  const story = table ? `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${row(first)}${row(next)}</w:tbl>` : first + next;
  const tag = kind === "header" ? "hdr" : "ftr";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${r}/${kind}" Target="story.xml"/></Relationships>`,
    "word/story.xml": `<w:${tag} xmlns:w="${w}">${story}</w:${tag}>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "async", "sync"] as const) for (const kind of ["header", "footer"]) {
  for (const table of [false, true]) for (const position of [-6, 6])
  it(`reserves shifted ${kind} extents before the next ${table ? "row" : "paragraph"} (${route}, ${position})`, async () => {
    const glyphs = await convert(storyInput(kind, position, table), route);
    const plain = await convert(storyInput(kind, 0, table), route);
    const at = (list: typeof glyphs, char: string) => list.find(g => g.unicode === char)!;
    close(at(glyphs, "X").baselineY - at(glyphs, "A").baselineY, Math.sign(position) * 3.45, "signed rise");
    const followingShift = at(glyphs, "N").baselineY - at(plain, "N").baselineY - at(glyphs, "A").baselineY + at(plain, "A").baselineY;
    if (!table) close(followingShift, position < 0 ? -3.45 : 0, "following baseline reserves the shifted descent", 0.051);
    else if (position < 0) assert.ok(followingShift <= -2, `the following row reserves at least 2pt of shifted descent: ${followingShift}`);
    assert.ok(at(glyphs, "N").baselineY < at(glyphs, "X").baselineY - 10, "next line stays below the shifted run");
  });
  it(`preserves zero, omitted position and automatic scripts in ${kind} (${route})`, async () => {
    const zero = await convert(storyInput(kind, 0, false, true), route);
    const omitted = await convert(storyInput(kind, undefined, false, true), route);
    assert.deepEqual(zero.map(g => [g.unicode, g.fontName, g.fontSize]), omitted.map(g => [g.unicode, g.fontName, g.fontSize]));
    for (const [index, glyph] of zero.entries()) for (const [coordinate, value] of glyph.matrix.entries())
      close(value, omitted[index]!.matrix[coordinate]!, "zero matches omitted geometry");
    const baseline = zero.find(g => g.unicode === "A")!.baselineY;
    for (const [char, rise] of [["U", 4.75], ["D", -1]] as const) {
      const glyph = zero.find(g => g.unicode === char)!;
      close(glyph.fontSize, 7, "automatic script size");
      close(glyph.baselineY - baseline, rise, "automatic script rise");
    }
  });
}
