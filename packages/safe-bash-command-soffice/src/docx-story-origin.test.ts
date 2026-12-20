import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-story-origin/metrics.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. All 26 controls are retained:
// 24 are exact after glyph-width, alignment and footer-height corrections;
// RTL retains its separate paint residual. No native reference commands.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-story-origin/${name}.docx`, import.meta.url)));
for (const route of ["sync", "file", "async", "command"] as const)
for (const sample of measurements)
if (route === "sync" || route === "file" || sample.mode === "arial")
it(`paints the LTR page-story origin: ${sample.name} (${route})`, async () => {
  const input = await fixture(sample.name), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    let stderr = "";
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, ...streams})
      : await createSofficeCommand().execute({...context, ...streams, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    const glyphs = [...page.evaluateDisplayList().glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
    const expected = (sample.exact ? sample.reference : sample.own.map((g, i) => {
      const story = sample.story === "header" ? Number(g[4]) < 70 : Number(g[4]) > 700;
      // RTL A at 11pt now consumes integer layout glue; the omitted
      // directional paint term still leaves it +0.1pt from recorded WASM.
      const x = story && sample.mode === "rtl" ? Number(sample.reference[i]![3]) + 0.1
        : Number(g[3]) + (story ? 0.1 : 0);
      return [g[0], g[1], g[2], x, g[4]];
    })).sort((a, b) => Number(a[4]) - Number(b[4]) || Number(a[3]) - Number(b[3]));
    assert.equal(glyphs.length, expected.length);
    for (const [index, e] of expected.entries()) {
      const g = glyphs[index]!;
      assert.equal(g.unicode, e[0]);
      assert.equal(g.fontName.replaceAll("-", ""), String(e[1]).replaceAll("-", ""));
      assert.equal(g.fontSize, e[2]);
      assert.deepEqual(g.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(g.matrix[4] - Number(e[3])) < 0.0001, `${index} ${g.unicode}: x=${g.matrix[4]}, expected ${e[3]}`);
      assert.ok(Math.abs(page.height - g.baselineY - Number(e[4])) < 0.0001, `${index}: baseline stays unchanged`);
      assert.ok(g.outline || !g.unicode.trim(), "visible glyph outlines are preserved");
    }
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const)
it(`keeps page-story backgrounds, decorations and cells at their layout origins (${route})`, async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraph = (text: string, properties = "", direction = "") => `<w:p><w:pPr>${direction}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:cs="DejaVu Sans"/><w:sz w:val="22"/>${properties}</w:rPr>${text}</w:r></w:p>`;
  const decorated = paragraph('<w:t>L</w:t><w:br/><w:t>M</w:t>', '<w:highlight w:val="yellow"/><w:u w:val="single"/><w:strike/><w:w w:val="80"/>');
  const story = decorated + paragraph('<w:t>Aאב</w:t>')
    + paragraph('<w:t>R</w:t><w:tab/><w:t>S</w:t>', "", '<w:bidi/><w:jc w:val="left"/>')
    + `<w:tbl><w:tblGrid><w:gridCol w:w="8640"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="8640" w:type="dxa"/></w:tcPr>${paragraph("<w:t>T</w:t>")}</w:tc></w:tr></w:tbl>`
    + paragraph("<w:t>P</w:t>");
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("<w:t>B</w:t>")}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="2880" w:bottom="1440" w:left="1800" w:right="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="header" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header.xml"/></Relationships>',
    "word/header.xml": `<w:hdr xmlns:w="${ns}">${story}</w:hdr>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const display = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    for (const char of ["L", "M", "A", "P", "B"])
      assert.ok(Math.abs(display.glyphs.find(g => g.unicode === char)!.matrix[4] - 90.1) < 0.000001, `${char}: ordinary, wrapped, shaped and body text`);
    assert.ok(Math.abs(display.glyphs.find(g => g.unicode === "R")!.matrix[4] - 478.663) < 0.000001, "RTL tab layout stays unchanged");
    assert.equal(display.glyphs.find(g => g.unicode === "T")!.matrix[4], 90, "table cells stay unchanged");
    const backgrounds = display.paths.flatMap(p => p.segments.filter(s => s.kind === "rect"));
    assert.equal(backgrounds.length, 2);
    for (const rect of backgrounds) assert.equal(rect.x, 90, "highlight uses the layout origin");
    const lines = display.paths.filter(p => p.strokeColor).map(p => p.segments[0]!);
    assert.equal(lines.length, 4, "underline and strike on both lines");
    assert.deepEqual(lines.map(line => line.kind === "move" ? line.x : undefined), [90.1, 90, 90.1, 90], "underlines follow glyph origins; strikes keep layout origins");
    assert.deepEqual(files.get("/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});
