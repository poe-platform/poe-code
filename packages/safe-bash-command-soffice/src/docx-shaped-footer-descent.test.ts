import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {docxStoryLayout, type DocxStoryStyle} from "./docx-stories.js";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const sources = new Map(await Promise.all(["header", "footer"].map(async story =>
  [story, new Uint8Array(await readFile(new URL(`./fixtures/docx-footer-linebox-descent/${story}.docx`, import.meta.url)))] as const)));
const sizes = [8, 9, 10, 11, 12, 16, 18, 24];
// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
// Top-down baselines in points. Only Hebrew footer 8/9/16pt differs from
// rounded raw descent. Horizontal Hebrew paint origin is a separate contract.
const measurements = [
  {story: "header", text: "A", font: "LiberationSans", y: [43.5, 44.45, 45.4, 46.3, 47.25, 51.05, 52.9, 58.55]},
  {story: "header", text: "א", font: "DejaVuSans", y: [43.45, 44.35, 45.3, 46.2, 47.15, 50.85, 52.7, 58.3]},
  {story: "footer", text: "A", font: "LiberationSans", y: [754.3, 754.1, 753.9, 753.65, 753.45, 752.6, 752.2, 750.95]},
  {story: "footer", text: "א", font: "DejaVuSans", y: [754.15, 753.85, 753.65, 753.4, 753.15, 752.2, 751.75, 750.35]}
];
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.0001, `${actual} != ${expected}`);

function input(story: string, text: string, size: number) {
  const entries = readZipArchiveEntries(sources.get(story)!);
  const tag = story === "footer" ? "ftr" : "hdr";
  entries.set(`word/parity-${story}.xml`, new TextEncoder().encode(
    `<w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:bidi w:val="0"/><w:jc w:val="left"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:${tag}>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of measurements) for (const [index, size] of sizes.entries())
if (route === "command" || route === "sync" || sample.story === "footer" && sample.text === "א" && [8, 9, 16].includes(size))
it(`anchors shaped line-box descent: ${sample.story} ${sample.text} ${size}pt (${route})`, async () => {
  const bytes = input(sample.story, sample.text, size), original = bytes.slice();
  const files = new Map([["/input.docx", bytes]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(value: Uint8Array) {stderr += new TextDecoder().decode(value);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0); assert.equal(page.width, 612); assert.equal(page.height, 792);
    const glyphs = page.evaluateDisplayList().glyphs;
    const story = glyphs.filter(g => sample.story === "header" ? g.baselineY > 722 : g.baselineY < 92);
    assert.equal(story.length, 1);
    const glyph = story[0]!;
    assert.equal(glyph.unicode, sample.text); assert.equal(glyph.fontName, sample.font); assert.equal(glyph.fontSize, size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    near(792 - glyph.baselineY, sample.y[index]!);
    if (sample.text === "A") near(glyph.matrix[4], 90.1);
    const body = glyphs.filter(g => !story.includes(g));
    assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
    for (const g of body) {near(792 - g.baselineY, 83.25); assert.equal(g.fontName, "LiberationSans"); assert.equal(g.fontSize, 12);}
  } finally {await fs.destroy();}
});

// These are source-preservation controls, not new WASM parity claims. Special
// portions retain their prior anchoring instead of taking ordinary font bounds.
for (const [name, style, size, baseline] of [
  ["explicit position", {position: 2}, 8, 37.9],
  ["explicit zero position", {position: 0}, 8, 37.9],
  ["raised", {baselineRise: 2}, 8, 37.9],
  ["lowered", {baselineRise: -2}, 8, 37.9],
  ["escapement", {escapementSize: 8, baselineRise: 2}, 8, 37.9],
  ["emphasis", {emphasis: 1}, 8, 37.9],
  ["border", {border: {width: 1, space: 1, color: "000000"}}, 8, 37.9],
  ["rotation", {rotation: true}, 8, 37.9],
  ["combined text", {combine: true}, 18, 38.1]
] satisfies [string, DocxStoryStyle, number, number][])
it(`preserves special shaped footer anchoring: ${name}`, () => {
  const layout = docxStoryLayout(612, 792, {
    header: [], footer: [{alignment: "left", direction: "ltr"}, {text: "א", size, sizeCs: size, fontFamilyCs: "DejaVu Sans", ...style}],
    margins: {left: 90, right: 90, top: 72, bottom: 72, header: 36, footer: 36}
  });
  const line = layout.footer.at(-1)!;
  assert.equal(line.shaped!.glyphs.length, 1);
  near(layout.footerY - line.ascent!, baseline);
});
