import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

// Original reproduction: LibreOffice WASM paints both 10/20 columns red.
const original = new Uint8Array(readFileSync(new URL("./fixtures/chart-series-color.pptx", import.meta.url)));
const solid = (color: string) => `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>`;
const point = (id: number, color: string) => `<c:dPt><c:idx val="${id}"/>${solid(color)}</c:dPt>`;
function deck(styles: string[]) {
  const entries = readZipArchiveEntries(original);
  const series = styles.map((style, id) => `<c:ser><c:idx val="${id}"/><c:order val="${id}"/><c:tx><c:v>Series ${id}</c:v></c:tx>${style}
    <c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strLit></c:cat>
    <c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numLit></c:val></c:ser>`).join("");
  entries.set("ppt/charts/chart1.xml", new TextEncoder().encode(`<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${series}</c:barChart></c:plotArea><c:legend/></c:chart></c:chartSpace>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/chart.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/chart.pptx"]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/chart.pptx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/output/chart.pdf"));
  } finally { await fs.destroy(); }
}
function columns(pdf: PdfDocument) {
  return pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).map(path => {
    const rectangle = path.segments.find(segment => segment.kind === "rect");
    assert.ok(rectangle);
    return { color: path.fillColor!, ...rectangle };
  });
}
const red = { r: 1, g: 0, b: 0 }, green = { r: 0, g: 1, b: 0 }, black = { r: 0, g: 0, b: 0 };
// The original deck authors accent1=4F81BD.
const blue = { r: 0.309804, g: 0.505882, b: 0.741176 };

const themed = new Uint8Array(readFileSync(new URL("./fixtures/chart-columns-theme.pptx", import.meta.url)));
const explicit = new Uint8Array(readFileSync(new URL("./fixtures/chart-columns-explicit-control.pptx", import.meta.url)));
function changeTheme(input: Uint8Array, stacked: boolean) {
  const entries = readZipArchiveEntries(input);
  function write(node: XmlElement, parent = ""): string {
    const value = parent === "accent1" ? "FF0000" : parent === "accent2" ? "00FFFF" : stacked && node.localName === "grouping" ? "stacked" : undefined;
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.name === "val" && value !== undefined ? value : a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName)).join("")}</${node.name}>`;
  }
  for (const path of ["ppt/theme/theme1.xml", "ppt/charts/chart1.xml"]) {
    entries.set(path, new TextEncoder().encode(write(parseXml(new TextDecoder().decode(entries.get(path))))));
  }
  return createStoredZipArchive(Object.fromEntries(entries));
}

it("uses the source theme for columns and legend keys with the same geometry as explicit fills", async () => {
  const inherited = await convert(themed), control = await convert(explicit);
  const expected = [{ r: 0, g: 0.666667, b: 0 }, { r: 0.666667, g: 0, b: 0.666667 }];
  const paths = columns(inherited), controls = columns(control);
  assert.equal(paths.length, 6);
  assert.deepEqual(controls.map(path => path.color), expected.flatMap(color => [color, color, color]));
  assert.deepEqual(paths, controls);
  assert.equal(inherited.extractText(), control.extractText());
});

for (const stacked of [false, true]) {
  it(`resolves a second theme for ${stacked ? "stacked" : "clustered"} columns while preserving explicit fills`, async () => {
    const paths = columns(await convert(changeTheme(themed, stacked)));
    const controls = columns(await convert(changeTheme(explicit, stacked)));
    assert.deepEqual(paths.map(path => path.color), [red, red, red, ...Array(3).fill({ r: 0, g: 1, b: 1 })]);
    assert.deepEqual(controls.map(path => path.color), [
      ...Array(3).fill({ r: 0, g: 0.666667, b: 0 }), ...Array(3).fill({ r: 0.666667, g: 0, b: 0.666667 })
    ]);
    assert.deepEqual(paths.map(({ color: _color, ...rect }) => rect), controls.map(({ color: _color, ...rect }) => rect));
  });
}

it("paints both columns red for the original explicit series fill", async () => {
  const pdf = await convert(original), bars = columns(pdf);
  assert.deepEqual(bars.map(bar => bar.color), [red, red]);
  assert.ok(Math.abs(bars[1]!.height / bars[0]!.height - 2) < 0.001);
  assert.ok(bars[0]!.x < bars[1]!.x);
  const text = pdf.extractText();
  assert.ok(text.indexOf("A") < text.indexOf("B"));
});

for (const [name, styles, expected] of [
  ["unstyled and two explicit series", ["", solid("FF0000"), solid("00FF00")], [blue, blue, blue, red, red, red, green, green, green]],
  ["point override with series fallback", [solid("FF0000") + point(1, "00FF00")], [red, green, red]],
  ["point override with theme fallback", [point(1, "000000")], [blue, black, blue]],
  ["out-of-order point overrides", [solid("FF0000") + point(1, "000000") + point(0, "00FF00")], [green, black, red]],
  ["line color without a series fill", ['<c:spPr><a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></c:spPr>'], [blue, blue, blue]]
] as const) {
  it(`resolves ${name} without changing data or category order`, async () => {
    const pdf = await convert(deck([...styles])), paths = columns(pdf);
    assert.deepEqual(paths.map(path => path.color), expected, "columns followed by each series legend swatch");
    for (let row = 0; row < styles.length; row++) {
      const [first, second] = paths.slice(row * 3, row * 3 + 2);
      assert.ok(Math.abs(second!.height / first!.height - 2) < 0.001);
      assert.ok(first!.x < second!.x);
      if (row) assert.ok(first!.x > paths[(row - 1) * 3]!.x);
    }
    const text = pdf.extractText();
    assert.ok(text.indexOf("A") < text.indexOf("B"));
  });
}
