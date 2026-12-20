import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {shapeDocxStory} from "./docx-story-bidi.js";
import type {DocxStoryPart} from "./docx-stories.js";
import measurements from "./fixtures/docx-story-bidi-alignment/metrics.json" with {type: "json"};
import origins from "./fixtures/docx-story-bidi-origin/metrics.json" with {type: "json"};

// Recorded actual Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 (LibreOfficeDev 24.8.8.0.0).
// Integer layout and per-glyph directional paint origins together match WASM.
// Input XML retains the recorded page, paragraph and explicit font properties.
function document(sample: typeof measurements[number]) {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const paragraph = (text: string, size: number, rtl: boolean) => `<w:p><w:pPr><w:bidi w:val="${rtl ? 1 : 0}"/><w:jc w:val="left"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const tag = sample.host === "header" ? "hdr" : "ftr";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/styles.xml": `<w:styles xmlns:w="${ns}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style></w:styles>`,
    "word/document.xml": `<w:document xmlns:w="${ns}" xmlns:r="${rel}"><w:body>${paragraph("Body control.", 12, false)}<w:sectPr><w:${sample.host}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${rel}/${sample.host}" Target="story.xml"/></Relationships>`,
    "word/story.xml": `<w:${tag} xmlns:w="${ns}">${paragraph(sample.script === "latin" ? "A" : "א", sample.size, true)}</w:${tag}>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

for (const route of ["command", "sync"] as const)
for (const sample of measurements) {
  // Run the reference matrix once; the shared synchronous renderer keeps
  // representatives of every distinct directional paint offset and both hosts.
  if (route === "sync" && !(sample.host === "header" && sample.script === "latin" && sample.size === 11)
    && !(sample.host === "footer" && sample.script === "hebrew" && [8, 9, 10].includes(sample.size))) continue;
  test(`integer story alignment: ${sample.host} ${sample.script} ${sample.size} (${route})`, async () => {
    const input = document(sample), original = input.slice();
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0);
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      const glyphs = page.evaluateDisplayList().glyphs;
      const target = glyphs.find(g => g.unicode === (sample.script === "latin" ? "A" : "א"))!;
      assert.ok(Math.abs(target.matrix[4] - sample.referenceX) < 1e-10, "recorded WASM target X, allowing only floating-point addition noise");
      assert.ok(Math.abs(target.baselineY - sample.referenceY) < 0.000001, "recorded baseline unchanged");
      assert.equal(target.fontSize, sample.size);
      assert.equal(target.fontName.split("+").at(-1), sample.script === "latin" ? "LiberationSans" : "DejaVuSans");
      assert.ok(target.outline, "visible target retains its font outline");
      const body = glyphs.filter(g => g !== target);
      const expected = origins[0]!.reference.glyphs.filter(g => g.char !== "A");
      assert.equal(body.length, expected.length);
      for (const [i, glyph] of body.entries()) {
        const control = expected[i]!;
        assert.equal(glyph.unicode, control.char);
        assert.equal(glyph.fontName.split("+").at(-1), control.font);
        assert.equal(glyph.fontSize, control.size);
        assert.ok(Math.abs(glyph.matrix[4] - control.x) < 0.000001, "body X unchanged");
        assert.equal(glyph.baselineY, control.y);
      }
      assert.deepEqual(input, original);
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(),
        route === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
    } finally {await fs.destroy();}
  });
}

for (const [width, shift] of [[432, 420.05], [432.05, 420.1], [12, 0.05], [1, 0]] as const)
test(`integer story glue retains the shaped advance at width ${width}`, () => {
  const shape = (alignment: "left" | "right" | "center") => shapeDocxStory([
    {alignment, direction: "rtl"}, {text: "A", fontFamily: "Arial", size: 18}
  ], width, 792)![0]!;
  const left = shape("left"), right = shape("right"), center = shape("center");
  // Independent Liberation Sans hmtx: A is 1366/2048 em. Only the
  // alignment consumes rounded twips; fit, glyph advance and paint stay raw.
  assert.equal(left.shaped!.width, 1366 * 18 / 2048);
  assert.equal(right.shaped!.glyphs[0]!.x, shift);
  assert.equal(center.shaped!.glyphs[0]!.x, (width - left.shaped!.width) / 2, "center remains unchanged");
  assert.equal(right.height, left.height); assert.equal(right.ascent, left.ascent);
  assert.equal(right.shaped!.width, left.shaped!.width);
  assert.equal(right.shaped!.glyphs[0]!.bidiOriginOffset, -0.1, "independent paint correction remains available");
  assert.deepEqual(right.shaped!.glyphs.map(g => ({...g, x: g.x - shift})), left.shaped!.glyphs);
});

for (const properties of [{}, {characterSpacing: 40}, {characterSpacing: -20}, {horizontalScale: 150}, {rotation: true},
  {border: {width: 0.5, space: 1, color: "FF0000"}}])
test(`right alignment preserves mixed-script geometry: ${JSON.stringify(properties)}`, () => {
  const parts: DocxStoryPart<never>[] = [{alignment: "left", direction: "rtl"},
    {text: "Aאב Aאב Aאב", fontFamily: "Arial", size: 11, ...properties}];
  const left = shapeDocxStory(parts, 35, 792)!;
  parts[0] = {alignment: "right", direction: "rtl"};
  const right = shapeDocxStory(parts, 35, 792)!;
  assert.equal(right.length, left.length, "wrapping unchanged");
  for (const [i, line] of right.entries()) {
    const before = left[i]!, shift = line.shaped!.glyphs[0]!.x - before.shaped!.glyphs[0]!.x;
    assert.equal(line.height, before.height); assert.equal(line.ascent, before.ascent);
    assert.equal(line.shaped!.width, before.shaped!.width, "fitting width unchanged");
    for (const [j, glyph] of line.shaped!.glyphs.entries()) {
      assert.ok(Math.abs(glyph.x - before.shaped!.glyphs[j]!.x - shift) < 0.000001);
      assert.deepEqual({...glyph, x: 0}, {...before.shaped!.glyphs[j]!, x: 0}, "relative advances and paint properties unchanged");
    }
    for (const [j, border] of line.shaped!.borders.entries()) {
      const previous = before.shaped!.borders[j]!;
      assert.ok(Math.abs(border.left - previous.left - shift) < 0.000001);
      assert.ok(Math.abs(border.right - previous.right - shift) < 0.000001);
      assert.deepEqual({...border, left: 0, right: 0}, {...previous, left: 0, right: 0});
    }
  }
});
