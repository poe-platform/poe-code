import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

// This is also the supplied Arial 18pt reference input. Change only chart text
// properties and labels; keep the package, plot and theme intact.
const original = readFileSync(new URL("./fixtures/chart-legend-right.pptx", import.meta.url));
function deck(family: string, size: number, first = "First", second = "Second", position = "r") {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement): string {
    if (node.localName === "defRPr") return `<a:defRPr sz="${size * 100}"><a:latin typeface="${escapeXlsx(family)}"/></a:defRPr>`;
    if (node.localName === "legendPos") return `<c:legendPos val="${position}"/>`;
    const text = node.text === "First" ? first : node.text === "Second" ? second : node.text;
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(text)}${node.children.map(write).join("")}</${node.name}>`;
  }
  entries.set(path, new TextEncoder().encode(write(parseXml(new TextDecoder().decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/chart.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/chart.pptx"]),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/chart.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.pdf", "chart.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/chart.pdf")).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
// Independent baseline differences in the attached LibreOffice WASM 24.8.8
// PDFs (@matbee/libreoffice-converter 2.7.2). Allow two 1/100 mm layout units.
for (const [family, size, gap] of [
  ["Arial", 12, 15.590], ["Arial", 18, 23.839], ["Arial", 24, 31.804],
  ["Calibri", 18, 21.600], ["Times New Roman", 18, 23.102]
] as const) it(`matches ${family} ${size}pt legend baseline spacing`, async () => {
  const {glyphs} = await convert(deck(family, size));
  const text = glyphs.map(g => g.unicode).join("");
  const first = glyphs[text.indexOf("First")]!, second = glyphs[text.indexOf("Second")]!;
  assert.ok(first && second);
  const actual = first.baselineY - second.baselineY;
  assert.ok(Math.abs(actual - gap) < 0.057, `${actual}pt, expected ${gap}pt`);
});

for (const position of ["r", "b"]) it(`wraps a long ${position} legend label and clears the next row`, async () => {
  const first = "First quarterly sales across every region and all product groups", second = "Second quarterly sales";
  const {glyphs, paths} = await convert(deck("Arial", 18, first, second, position));
  const text = glyphs.map(g => g.unicode).join("");
  // Wrapping consumes boundary spaces but must retain every word in order.
  const start = text.indexOf("First"), end = text.indexOf("Second");
  assert.ok(start >= 0 && end > start);
  const wrapped = glyphs.slice(start, end), following = glyphs.slice(end);
  assert.equal(wrapped.map(g => g.unicode).join("").split(" ").join(""), first.split(" ").join(""));
  assert.equal(following.map(g => g.unicode).join("").split(" ").join(""), second.split(" ").join(""));
  const baselines = [...new Set(wrapped.map(g => g.baselineY))];
  assert.ok(baselines.length > 1, "long label wraps");
  assert.ok(Math.min(...baselines) - following[0]!.baselineY > 23.7, "next entry clears the last wrapped line");
  assert.ok([...wrapped, ...following].every(g => g.matrix[4] >= 72 && g.matrix[4] + g.advanceWidth <= 504 && g.baselineY > 180));
  const bars = paths.flatMap(p => p.segments.filter(s => s.kind === "rect" && Math.abs(s.width - s.height) > 0.001 && p.fillColor && p.fillColor.b !== p.fillColor.r));
  assert.ok(bars.every(bar => bar.kind === "rect" && (position === "r"
    ? bar.x + bar.width < wrapped[0]!.matrix[4] : bar.y > baselines[0]! + 18)), `legend clears the plot: ${JSON.stringify({bars, baselines})}`);
});
