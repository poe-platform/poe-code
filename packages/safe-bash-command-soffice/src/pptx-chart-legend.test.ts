import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const right = readFileSync(new URL("./fixtures/chart-legend-right.pptx", import.meta.url));
const omitted = readFileSync(new URL("./fixtures/chart-legend-omitted.pptx", import.meta.url));
const bottom = readFileSync(new URL("./fixtures/chart-legend-bottom.pptx", import.meta.url));
function editLegend(position?: string) {
  const entries = readZipArchiveEntries(right), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement): string {
    if (node.localName === "legend") return position ? `<c:legend><c:legendPos val="${position}"/></c:legend>` : "";
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(write).join("")}</${node.name}>`;
  }
  entries.set(path, new TextEncoder().encode(write(parseXml(new TextDecoder().decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/chart.pptx", input);
    let stderr = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/chart.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/chart.pptx"), new Uint8Array(input));
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/chart.pdf"));
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    const rectangles = paths.filter(p => p.fillColor && p.fillColor.b !== p.fillColor.r).map(p => {
      const rect = p.segments.find(s => s.kind === "rect");
      assert.ok(rect);
      return rect;
    });
    return { pdf, bars: rectangles.filter(r => r.width !== r.height), swatches: rectangles.filter(r => r.width === r.height) };
  } finally { await fs.destroy(); }
}

it("places authored right and bottom legends outside their plots and preserves chart data", async () => {
  const r = await convert(right), b = await convert(bottom), none = await convert(editLegend());
  assert.equal(r.swatches.length, 2); assert.equal(b.swatches.length, 2);
  assert.equal(none.swatches.length, 0);
  const [r1, r2] = r.swatches, [b1, b2] = b.swatches;
  assert.equal(r1!.x, r2!.x, "right legend is vertical");
  assert.ok(r1!.y > r2!.y);
  assert.equal(b1!.y, b2!.y, "bottom legend is horizontal");
  assert.ok(b1!.x < b2!.x);
  assert.ok(r.bars.every(bar => bar.x + bar.width < r1!.x), "right legend clears plot");
  assert.ok(b.bars.every(bar => bar.y > b1!.y + b1!.height), "bottom legend clears plot");
  assert.ok(r.bars[0]!.width < b.bars[0]!.width, "right legend reserves plot width");
  assert.ok(b.bars[0]!.height < r.bars[0]!.height, "bottom legend reserves plot height");
  assert.equal(none.bars[0]!.width, b.bars[0]!.width);
  assert.equal(none.bars[0]!.height, r.bars[0]!.height);
  for (const result of [r, b, none]) {
    assert.deepEqual(result.pdf.extractText().split("\n").map(t => t.trim()).filter(t => t !== "" && Number.isFinite(Number(t))).map(Number).sort((a,b) => a-b), [0, 5, 10, 15, 20, 25]);
    for (const rect of [...result.bars, ...result.swatches]) {
      assert.ok(rect.x >= 72 && rect.y >= 180);
      assert.ok(rect.x + rect.width <= 504 && rect.y + rect.height <= 468);
    }
    assert.equal(result.bars.length, 4);
    const ratios = result.bars.map(bar => Math.round(bar.height / result.bars[0]!.height * 1000));
    assert.deepEqual(ratios, r.bars.map(bar => Math.round(bar.height / r.bars[0]!.height * 1000)));
    const text = result.pdf.extractText();
    assert.equal(text.includes("First"), result !== none);
    assert.equal(text.includes("Second"), result !== none);
  }
});

for (const [name, input] of [["empty legendPos", right], ["omitted legendPos", omitted]] as const) {
  it(`defaults ${name} to the same right-side legend and plot layout as explicit r`, async () => {
    const explicit = await convert(editLegend("r")), implicit = await convert(input);
    assert.deepEqual(implicit.bars, explicit.bars);
    assert.deepEqual(implicit.swatches, explicit.swatches);
    assert.deepEqual(implicit.pdf.getPage(0).evaluateDisplayList().glyphs, explicit.pdf.getPage(0).evaluateDisplayList().glyphs);
  });
}
