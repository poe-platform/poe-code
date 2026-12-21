import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

type Story = "body" | "footnote" | "endnote";
type Route = "command" | "sync" | "async" | "file";
function fixture(story: Story, underline: string, neighbors = false, selected = "123") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string, kind: string, color = "0080FF") => `<w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/><w:u w:val="${kind}" w:color="${color}"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const paragraph = `<w:p>${run("A", neighbors ? underline : "none", neighbors ? "FF0000" : "0080FF")}${run(selected, underline)}${run("B", neighbors ? underline : "none")}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body>${story === "body" ? paragraph : `<w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${story}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/_rels/document.xml.rels": `<Relationships>${story === "body" ? "" : `<Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}s" Target="${story}s.xml"/>`}</Relationships>`,
    ...(story === "body" ? {} : {[`word/${story}s.xml`]: `<w:${story}s ${ns}><w:${story} w:id="1">${paragraph}</w:${story}></w:${story}s>`})
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" || route === "async" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Actual Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0:
// Courier New 12pt A123B, only 123 underlined. Footnote x=84.3, endnote x=82.1;
// width=21.6, baseline offset=1.9, thickness=0.8. Body twins use the same local frame.
for (const route of ["command", "sync"] as const) for (const story of ["body", "footnote", "endnote"] as const)
it(`keeps isolated ${story} underline at its glyph origin (${route})`, async t => {
  const plain = await convert(fixture(story, "none"), route);
  for (const kind of ["single", "dotted", "dash"])
    await t.test(kind, async () => {
      const actual = await convert(fixture(story, kind), route);
      const glyphs = (page: typeof actual) => page.glyphs.map(({unicode, fontName, fontSize, matrix, advanceWidth, color}) => ({unicode, fontName, fontSize, matrix: matrix.map(value => Math.round(value * 1e6) / 1e6), advanceWidth: Math.round(advanceWidth * 1e6) / 1e6, color}));
      assert.deepEqual(glyphs(actual), glyphs(plain), "glyphs, widths, baselines and colors stay unchanged");
      const strokes = actual.paths.filter(path => path.strokeColor?.b === 1);
      assert.equal(strokes.length, 1);
      const stroke = strokes[0]!, [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const glyph = actual.glyphs.find(glyph => glyph.unicode === "2")!;
      const first = actual.glyphs[actual.glyphs.indexOf(glyph) - 1]!;
      assert.ok(Math.abs(start.x - first.matrix[4]) < 1e-6, `stroke ${start.x}, glyph ${first.matrix[4]}`);
      assert.ok(Math.abs(end.x - start.x - 21.6) < 1e-6);
      assert.ok(Math.abs(first.baselineY - start.y - 1.9) < 1e-6);
      assert.equal(start.y, end.y);
      assert.equal(stroke.strokeWidth, 0.8);
      assert.deepEqual(stroke.dashArray ?? [], kind === "dash" ? [3.2, 1.6] : kind === "dotted" ? [0.8] : []);
      assert.equal(stroke.dashPhase ?? 0, 0);
      // Preserve each renderer's existing serialization precision for authored 0080FF.
      assert.deepEqual(stroke.strokeColor, {r: 0, g: route === "sync" ? 0.501961 : 128 / 255, b: 1});
    });
});
for (const route of ["async", "file"] as const)
it(`exposes isolated note origin through ${route}`, async () => {
  const actual = await convert(fixture(route === "async" ? "endnote" : "footnote", "dash"), route);
  const stroke = actual.paths.find(path => path.strokeColor?.b === 1)!, start = stroke.segments[0]!;
  const second = actual.glyphs.findIndex(glyph => glyph.unicode === "2");
  assert.ok(start.kind === "move");
  assert.ok(Math.abs(start.x - actual.glyphs[second - 1]!.matrix[4]) < 1e-6);
});

for (const route of ["command", "sync"] as const) for (const story of ["footnote", "endnote"] as const)
it(`preserves common ${story} selections and control portions (${route})`, async t => {
  for (const [label, neighbors, selected] of [["common neighbors", true, "123"], ["ordinary space", false, "1 23"], ["WJ", false, "1\u206023"], ["FEFF", false, "1\ufeff23"]] as const)
    await t.test(label, async () => {
      const actual = await convert(fixture(story, "dash", neighbors, selected), route);
      const first = actual.glyphs.find(glyph => glyph.unicode === "A")!;
      const digit = actual.glyphs[actual.glyphs.indexOf(first) + 1]!;
      const stroke = actual.paths.find(path => path.strokeColor?.b === 1)!;
      const start = stroke.segments[0]!;
      assert.ok(start.kind === "move");
      assert.ok(Math.abs(start.x - (digit.matrix[4] - 0.1)) < 1e-6, `${label}: common/control origin stays on its existing layout frame`);
    });
});
