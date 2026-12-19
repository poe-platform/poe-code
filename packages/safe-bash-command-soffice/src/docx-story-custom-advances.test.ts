import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import {renderDocxStory} from "./docx-stories.js";
import measurements from "./fixtures/docx-story-custom-advances/metrics.json" with {type: "json"};

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function document(sample: typeof measurements[number]) {
  const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const text = sample.kind === "literal" ? run("2Z".repeat(sample.count))
    : (`<w:fldSimple w:instr=" DOCPROPERTY &quot;Client Name&quot; \\* MERGEFORMAT ">${run("2")}</w:fldSimple>${run("Z")}`).repeat(sample.count);
  const tag = sample.story === "header" ? "hdr" : "ftr";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="custom" Type="${rel}/custom-properties" Target="docProps/custom.xml"/></Relationships>`,
    "docProps/custom.xml": `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Client Name"><vt:lpwstr>2</vt:lpwstr></property></Properties>`,
    "word/document.xml": `<w:document xmlns:w="${ns}" xmlns:r="${rel}"><w:body>${["one", "two"].map((page, index) => `<w:p>${index ? "<w:pPr><w:pageBreakBefore/></w:pPr>" : ""}<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Body page ${page}.</w:t></w:r></w:p>`).join("")}<w:sectPr><w:${sample.story}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${rel}/${sample.story}" Target="story.xml"/></Relationships>`,
    "word/story.xml": `<w:${tag} xmlns:w="${ns}"><w:p>${text}</w:p></w:${tag}>`,
    "word/styles.xml": `<w:styles xmlns:w="${ns}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// These six two-page controls distinguish completed field advances from painted
// glyph widths: the repeated literal controls were already pixel-exact.
for (const sample of measurements)
it(`keeps ${sample.story} ${sample.kind} ${sample.count} custom-property portion advances`, async () => {
  const input = document(sample), original = input.slice();
  const fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 2);
    for (let pageIndex = 0; pageIndex < pdf.pageCount; pageIndex++) {
      const page = pdf.getPage(pageIndex), {glyphs} = page.evaluateDisplayList();
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      const story = glyphs.filter(g => sample.story === "header" ? g.baselineY > 720 : g.baselineY < 72);
      assert.equal(story.map(g => g.unicode).join(""), "2Z".repeat(sample.count));
      assert.equal(glyphs.filter(g => !story.includes(g)).map(g => g.unicode).join(""), `Body page ${pageIndex ? "two" : "one"}.`);
      for (const [index, glyph] of story.entries()) {
        const [x, y] = sample.origins[index]!;
        assert.ok(Math.abs(glyph.matrix[4] - x!) < 0.0001, `glyph ${index}: x=${glyph.matrix[4]}, expected ${x}`);
        assert.ok(Math.abs(page.height - glyph.baselineY - y!) < 0.0001, "unchanged baseline");
        assert.equal(glyph.fontName, "LiberationSans"); assert.equal(glyph.fontSize, 10);
        assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
        assert.ok(Math.abs(glyph.advanceWidth - (glyph.unicode === "2" ? 5.56 : 6.10)) < 0.000001, "painting keeps the font width");
      }
    }
  } finally {await fs.destroy();}
});

for (const fixed of [false, true]) it(`keeps a multi-character custom cache in one completed layout portion (${fixed})`, () => {
  const style = {fontFamily: "Arial" as const, size: 10};
  const parts = [{text: "222", custom: {name: "user-defined" as const, property: "Client Name", id: 0, dataStyle: "N0" as const, fixed}, ...style}, {text: "Z\n", ...style}];
  const original = structuredClone(parts);
  const lines = renderDocxStory(parts, 432, 792, 1, 1, "decimal", true, undefined, false, undefined, false, true);
  assert.equal(lines.length, 1);
  const runs = lines[0]!.runs;
  assert.deepEqual(runs.map(run => "text" in run ? run.text : undefined), ["222", "Z"]);
  assert.equal(runs[0]!.x, 0);
  // Three 1139/2048-em glyphs at 10pt round once to 16.7pt, not 3 * 5.55pt.
  assert.ok(Math.abs(runs[1]!.x - 16.7) < 0.000001);
  assert.deepEqual(parts, original);
});
