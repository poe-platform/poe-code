import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/scatter-square10.pptx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();

async function convert(size: string | undefined, invalid = false) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  function write(node: XmlElement, parent = ""): string {
    if (parent === "marker" && node.localName === "size") return size === undefined ? "" : `<c:size val="${escapeXlsx(size)}"/>`;
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(child => write(child, node.localName)).join("")}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  const input = createStoredZipArchive(Object.fromEntries(entries)), fs = createMemoryFuseFileSystem();
  const previous = encoder.encode("previous PDF");
  await writeFuseFile(fs, "/deck.pptx", input);
  await writeFuseFile(fs, "/deck.pdf", previous);
  let stderr = "";
  try {
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    if (invalid) {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("Invalid PPTX chart"), stderr);
      assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
      return;
    }
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
    const display = pdf.getPage(0).evaluateDisplayList();
    const markerPaths = display.paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r);
    const markers = markerPaths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
    assert.equal(markers.length, 3);
    for (const marker of markers) {
      assert.ok(Math.abs(marker.width - Number(size ?? 5)) < 0.001);
      assert.ok(Math.abs(marker.height - Number(size ?? 5)) < 0.001);
    }
    return { centers: markers.map(m => [m.x + m.width / 2, m.y + m.height / 2]),
      axes: display.paths.filter(path => !markerPaths.includes(path)), text: pdf.extractText() };
  } finally { await fs.destroy(); }
}

it("honors authored scatter marker sizes with stable centers, axes and text", async () => {
  const baseline = await convert(undefined);
  for (const size of ["2", "4", "10", "12", "72"]) {
    const actual = await convert(size);
    assert.deepEqual(actual?.axes, baseline?.axes);
    assert.equal(actual?.text, baseline?.text);
    actual!.centers.forEach((center, i) => center.forEach((value, axis) =>
      assert.ok(Math.abs(value - baseline!.centers[i]![axis]!) < 0.001)));
  }
});

for (const size of ["1", "73", "-4", "4.5", "", "NaN", "Infinity", "0x10", "1e1", "9".repeat(129)])
  it(`rejects invalid scatter marker size ${size.slice(0, 16)} atomically`, async () => { await convert(size, true); });
