import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import recorded from "./fixtures/odt-header-distance/recorded.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

async function convert(file: string, format: "docx" | "pdf") {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-header-distance/${file}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.odt"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

// Compact recorded WASM expectations; no converter or native oracle runs in tests.
// DOCX checks both header distance and occupied body top. Direct PDF checks
// authored distances and absolute baselines from the resolved font metrics.
for (const font of ["Arial", "Times New Roman", "Courier New"]) {
  const cases = recorded.cases.filter(row => row.font === font);
  const control = cases.find(row => row.top === 36)!;
  it(`positions ${font} PDF headers by the authored top margin, independent of header height and gaps`, async () => {
    const baseline = PdfDocument.load(await convert(control.file, "pdf")).getPage(0);
    const baselineGlyph = baseline.evaluateDisplayList().glyphs[0]!;
    const baselineY = baseline.height - baselineGlyph.baselineY;
    for (const row of cases) {
      const pdf = PdfDocument.load(await convert(row.file, "pdf")), page = pdf.getPage(0);
      assert.equal(pdf.pageCount, 1, row.file);
      assert.deepEqual([page.width, page.height], [612, 792]);
      const glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${row.headerY === null ? "" : "Header marker"}Body markerNext paragraph`, row.file);
      if (row.headerY === null) {
        const bodyY = font === "Arial" ? [70.9, 91.6] : font === "Times New Roman" ? [70.8, 91.5] : [69, 89.4];
        const baselines = [...new Set(glyphs.map(glyph => page.height - glyph.baselineY))];
        assert.equal(baselines.length, bodyY.length);
        baselines.forEach((y, index) => assert.ok(Math.abs(y - bodyY[index]!) < 0.015, row.file));
        continue;
      }
      const first = glyphs[0]!;
      assert.ok(Math.abs(page.height - first.baselineY - row.headerY) < 0.015, `${row.file}: expected ${row.headerY}, got ${page.height - first.baselineY}`);
      assert.equal(first.fontSize, 18);
      assert.equal(first.fontName.split("+").at(-1), baselineGlyph.fontName.split("+").at(-1));
      // Compare each font against its own control; do not bake its baseline residual into margins.
      assert.ok(Math.abs((page.height - first.baselineY - baselineY) - (row.headerY - control.headerY!)) < 0.001, row.file);
      assert.equal(first.matrix[4], baselineGlyph.matrix[4]);
    }
  });
  for (const row of cases) it(`exports the recorded DOCX header geometry: ${row.file}`, async () => {
    const parts = readZipArchiveEntries(await convert(row.file, "docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const margins = nodes.find(node => node.localName === "pgMar")!;
    const attribute = (name: string) => Number(margins.attributes.find(attr => attr.localName === name)!.value);
    assert.deepEqual([attribute("left"), attribute("right"), attribute("bottom")], [1080, 1080, 1080]);
    assert.equal(attribute("top"), row.bodyTopTwips);
    assert.equal(attribute("header"), row.headerTwips ?? 720);
    assert.deepEqual(nodes.filter(node => node.localName === "t").map(node => node.text), ["Body marker", "Next paragraph"]);
    assert.equal(nodes.filter(node => node.localName === "headerReference").length, row.headerTwips === null ? 0 : 1);
    if (row.headerTwips !== null) {
      const header = [...elements(parseXml(new TextDecoder().decode(parts.get("word/header1.xml"))))];
      assert.deepEqual(header.filter(node => node.localName === "t").map(node => node.text), ["Header marker"]);
    } else assert.equal(parts.has("word/header1.xml"), false);
  });
}

// Additional recorded WASM controls at the same 36pt page top separate font
// metrics from authored header distance. The 18pt matrix is covered above.
for (const [font, family, baselines] of [
  ["arial", "Helvetica", [46.3, 58.55]],
  ["times", "Times-Roman", [46.25, 58.4]],
  ["courier", "LiberationMono", [45.15, 56]]
] as const) for (const [index, size] of [11, 24].entries()) {
  it(`anchors the ${size}pt ${font} ODT header using its resolved font ascent`, async () => {
    const pdf = PdfDocument.load(await convert(`${font}-top36-size${size}.odt`, "pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Header markerBody markerNext paragraph");
    const header = glyphs.slice(0, "Header marker".length);
    for (const glyph of header) {
      assert.equal(glyph.fontSize, size);
      assert.equal(glyph.fontName.split("+").at(-1), family);
      assert.ok(Math.abs(page.height - glyph.baselineY - baselines[index]!) < 0.015,
        `expected ${baselines[index]}, got ${page.height - glyph.baselineY}`);
    }
  });
}
