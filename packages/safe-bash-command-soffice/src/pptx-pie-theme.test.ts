import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

// LibreOffice WASM 24.8.8 renders these unchanged inputs with 4F81BD/C0504D
// and 00AA00/0000FF respectively; both charts contain the same 10/20 values.
const original = new Uint8Array(readFileSync(new URL("./fixtures/chart-pie.pptx", import.meta.url)));
const modified = new Uint8Array(readFileSync(new URL("./fixtures/chart-pie-theme.pptx", import.meta.url)));
const green = { r: 0, g: 0.666667, b: 0 }, blue = { r: 0, g: 0, b: 1 };
const red = { r: 1, g: 0, b: 0 }, black = { r: 0, g: 0, b: 0 };
const solid = (color: string) => `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>`;
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function rewrite(entries: Map<string, Uint8Array>, path: string, content: (node: XmlElement, value: string) => string,
  attribute: (node: XmlElement, name: string, value: string) => string = (_node, _name, value) => value) {
  const serialize = (node: XmlElement): string => `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(attribute(node, a.name, a.value))}"`).join("")}>${content(node, node.content.map(c => c.kind === "element" ? serialize(c) : escape(c.text)).join(""))}</${node.name}>`;
  entries.set(path, new TextEncoder().encode(serialize(parseXml(new TextDecoder().decode(entries.get(path)!)))));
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
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/chart.pdf"));
    const paths = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
    const slices = paths.filter(path => path.segments.some(segment => segment.kind === "cubic"));
    const swatches = paths.filter(path => path.segments.some(segment => segment.kind === "rect"));
    assert.equal(slices.length, 2);
    if (swatches.length) assert.deepEqual(swatches.map(path => path.fillColor), slices.map(path => path.fillColor), "legend follows slice colors");
    return { colors: slices.map(path => path.fillColor), geometry: slices.map(path => path.segments), text: pdf.extractText() };
  } finally { await fs.destroy(); }
}

it("uses the presentation accents for automatic pie colors without changing values or angles", async () => {
  const before = await convert(original), after = await convert(modified);
  assert.deepEqual(before.colors, [{ r: 0.309804, g: 0.505882, b: 0.741176 }, { r: 0.752941, g: 0.313725, b: 0.301961 }]);
  assert.deepEqual(after.colors, [green, blue]);
  assert.deepEqual(after.geometry, before.geometry);
  assert.equal(after.text, before.text);
});

it("follows the selected layout/master/theme relationships instead of guessing theme1", async () => {
  const entries = readZipArchiveEntries(original), changed = readZipArchiveEntries(modified);
  entries.set("ppt/custom/colors.xml", changed.get("ppt/theme/theme1.xml")!);
  entries.set("ppt/custom/master.xml", entries.get("ppt/slideMasters/slideMaster1.xml")!);
  entries.set("ppt/custom/_rels/master.xml.rels", new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="colors" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/theme" Target="colors.xml"/></Relationships>'));
  rewrite(entries, "ppt/slideLayouts/_rels/slideLayout7.xml.rels", (_node, content) => content,
    (_node, name, value) => name === "Target" ? "../custom/master.xml" : value);
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries))), expected = await convert(modified);
  assert.deepEqual(actual.colors, [green, blue]);
  assert.deepEqual(actual, expected);
});

for (const [name, style, expected] of [
  ["series RGB", solid("FF0000"), [red, red]],
  ["point RGB with theme fallback", `<c:dPt><c:idx val="1"/>${solid("000000")}</c:dPt>`, [green, black]],
  ["point RGB with series fallback", `${solid("FF0000")}<c:dPt><c:idx val="1"/>${solid("000000")}</c:dPt>`, [red, black]]
] as const) it(`prioritizes ${name} over automatic pie colors`, async () => {
  const entries = readZipArchiveEntries(modified);
  rewrite(entries, "ppt/charts/chart1.xml", (node, content) => node.localName === "ser" ? content + style : content);
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries))), reference = await convert(modified);
  assert.deepEqual(actual.colors, expected);
  assert.deepEqual(actual.geometry, reference.geometry);
  assert.equal(actual.text, reference.text);
});

it("uses a chart theme override for both slices and legend swatches", async () => {
  const entries = readZipArchiveEntries(original);
  entries.set("ppt/charts/_rels/chart1.xml.rels", new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="colors" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/themeOverride" Target="../theme/chart-colors.xml"/></Relationships>'));
  entries.set("ppt/theme/chart-colors.xml", new TextEncoder().encode('<a:themeOverride xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:clrScheme name="Chart"><a:accent1><a:srgbClr val="00AA00"/></a:accent1><a:accent2><a:srgbClr val="0000FF"/></a:accent2></a:clrScheme></a:themeOverride>'));
  rewrite(entries, "ppt/charts/chart1.xml", (node, content) => node.localName === "chart" ? content + '<c:legend/>' : content);
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  assert.deepEqual(actual.colors, [green, blue]);
});
