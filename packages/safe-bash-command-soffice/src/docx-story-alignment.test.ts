import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {renderDocxStory, type DocxStoryPart} from "./docx-stories.js";
import measurements from "./fixtures/docx-story-alignment/metrics.json" with {type: "json"};

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function document(sample: typeof measurements[number]) {
  const tag = sample.story === "header" ? "hdr" : "ftr";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${ns}" xmlns:r="${rel}"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>BODY marker</w:t></w:r></w:p><w:sectPr><w:${sample.story}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="${sample.leftTwips}" w:right="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${rel}/${sample.story}" Target="story.xml"/></Relationships>`,
    "word/story.xml": `<w:${tag} xmlns:w="${ns}"><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="${sample.align}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${sample.family}"/><w:sz w:val="22"/></w:rPr><w:t>${sample.text}</w:t></w:r></w:p></w:${tag}>`,
    "word/styles.xml": `<w:styles xmlns:w="${ns}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. All 58 controls retain every
// glyph's position, font and size, including the unchanged body and left alignment.
for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of measurements)
if (route === "sync" || sample.family === "Arial" && sample.leftTwips === 1801 && sample.align === "center")
it(`aligns ${sample.story} ${sample.family} ${sample.align} ${sample.text} at ${sample.leftTwips} twips (${route})`, async () => {
  const input = document(sample), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, ...streams})
      : await createSofficeCommand().execute({...context, ...streams, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    const pdf = PdfDocument.load(buffered ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = [...page.evaluateDisplayList().glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
    const expectedGlyphs = [...sample.glyphs].sort((a, b) => Number(a[4]) - Number(b[4]) || Number(a[3]) - Number(b[3]));
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.length, expectedGlyphs.length);
    for (const [index, expected] of expectedGlyphs.entries()) {
      const glyph = glyphs[index]!;
      assert.equal(glyph.unicode, expected[0]);
      assert.equal(glyph.fontName, expected[1]);
      assert.equal(glyph.fontSize, expected[2]);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - Number(expected[3])) < 0.0001, `${index}: x=${glyph.matrix[4]}, expected ${expected[3]}`);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(expected[4])) < 0.0001, `${index}: unchanged baseline`);
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered ? ["input.docx"] : ["input.docx", "output"]);
    if (!buffered) assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});

// Independently read Liberation Sans hmtx: A/V = 1366/2048 em each,
// AV kerning = -152/2048 em. PDF tracking at 11pt is 1.991/-0.99pt.
// Style boundaries must retain their existing advances after a common shift.
for (const [properties, expected] of [
  [{autoKerning: true}, 418.2],
  [{characterSpacing: 40}, 413.4],
  [{characterSpacing: -20}, 418.35],
  [{horizontalScale: 150}, 410.05]
] as const)
it(`retains formatted story advances during integer alignment: ${JSON.stringify(properties)}`, () => {
  const parts: DocxStoryPart<never>[] = [
    {alignment: "left"},
    {text: "AV", fontFamily: "Arial", size: 11, underline: true, ...properties},
    {text: "\n"}
  ];
  const render = () => renderDocxStory(parts, 432, 792, 1, 1, "decimal", true, undefined, false, undefined, false, true);
  const left = render();
  parts[0] = {alignment: "right"};
  const right = render();
  assert.equal(right.length, left.length);
  assert.ok(Math.abs(right[0]!.runs[0]!.x - expected) < 0.00001);
  assert.deepEqual(right.map(line => ({...line, runs: line.runs.map(run => ({...run, x: run.x - expected}))})), left);
});

it("aligns each wrapped story line without changing cell widths or shaped RTL", () => {
  const parts: DocxStoryPart<never>[] = [{alignment: "right"}, {text: "AA AA\n", fontFamily: "Arial", size: 11}];
  const lines = renderDocxStory(parts, 20, 792, 1, 1, "decimal", true, undefined, false, undefined, false, true);
  assert.equal(lines.length, 2);
  for (const [index, line] of lines.entries()) {
    assert.equal(line.runs.length, 1);
    assert.equal(line.runs[0]!.x, [2.3, 5.4][index]);
    assert.equal("text" in line.runs[0]! && line.runs[0].text, ["AA ", "AA"][index]);
  }
  const row: DocxStoryPart<never>[] = [{row: [{width: 20, parts}]}];
  const render = (parts: DocxStoryPart<never>[], pageStory: boolean) => renderDocxStory(parts, 20, 792, 1, 1, "decimal", true, undefined, false, undefined, false, pageStory);
  assert.deepEqual(render(row, true), render(row, false));
  const rtl: DocxStoryPart<never>[] = [{alignment: "right", direction: "rtl"}, {text: "אב\n", fontFamily: "Arial", size: 11}];
  const shaped = (pageStory: boolean) => render(rtl, pageStory).map(line => ({height: line.height, ascent: line.ascent,
    glyphs: line.shaped?.glyphs.map(glyph => ({text: glyph.unicode, x: glyph.x, advance: glyph.advance, size: glyph.size}))}));
  assert.deepEqual(shaped(true), shaped(false));
});

it("retains cross-style kerning and tab positions while aligning ordinary story text", () => {
  const parts: DocxStoryPart<never>[] = [
    {alignment: "right"},
    {text: "A", fontFamily: "Arial", size: 11, autoKerning: true, color: "FF0000"},
    {text: "V\n", fontFamily: "Arial", size: 11, autoKerning: true, color: "0000FF"}
  ];
  const render = (pageStory: boolean) => renderDocxStory(parts, 432, 792, 1, 1, "decimal", true, undefined, false, undefined, false, pageStory);
  const aligned = render(true);
  assert.equal(aligned[0]!.runs[0]!.x, 418.2);
  assert.ok(Math.abs(aligned[0]!.runs[1]!.x - aligned[0]!.runs[0]!.x - (7.337 - 152 * 11 / 2048)) < 0.00001);
  parts[1] = {text: "A\t", fontFamily: "Arial", size: 11};
  assert.deepEqual(render(true), render(false));
});
