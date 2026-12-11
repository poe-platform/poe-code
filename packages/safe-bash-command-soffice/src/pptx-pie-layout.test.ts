import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/chart-pie.pptx", import.meta.url));
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// The untitled 6x3in frame at (1,2)in has center (287.97,251.97) and
// radius 98.05pt in top-down coordinates in LibreOffice WASM 24.8.8.
// The inherited Calibri 18pt bottom legend reserves one 21.6pt row.
// No Cartesian margins apply.
for (const { name, title, legend, centerY, radius } of [
  { name: "no title or legend", title: "none", legend: false, centerY: 252, radius: 98.05 },
  { name: "explicit title", title: "explicit", legend: false, centerY: 270.44, radius: 79.64 },
  { name: "automatic title", title: "automatic", legend: false, centerY: 270.44, radius: 79.64 },
  { name: "bottom legend", title: "none", legend: true, centerY: 241.2, radius: 87.28 },
  { name: "title and bottom legend", title: "explicit", legend: true, centerY: 259.64, radius: 68.84 }
]) it(`centers a PPTX pie without Cartesian margins: ${name}`, async () => {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  const serialize = (node: XmlElement): string => {
    if (node.localName === "autoTitleDeleted") return `<c:autoTitleDeleted val="${title === "automatic" ? 0 : 1}"/>`;
    const extra = node.localName === "chart"
      ? (title === "explicit" ? "<c:title><c:tx><c:rich><a:p><a:r><a:t>Pie title</a:t></a:r></a:p></c:rich></c:tx></c:title>" : "") + (legend ? '<c:legend><c:legendPos val="b"/></c:legend>' : "")
      : "";
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}>${node.content.map(c => c.kind === "element" ? serialize(c) : escape(c.text)).join("")}${extra}</${node.name}>`;
  };
  entries.set(path, new TextEncoder().encode(serialize(parseXml(new TextDecoder().decode(entries.get(path)!)))));
  const input = createStoredZipArchive(Object.fromEntries(entries)), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/pie.pptx", input);
    let stderr = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/pie.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/pie.pdf")), page = pdf.getPage(0);
    const paths = page.evaluateDisplayList().paths;
    const slices = paths.filter(path => path.fillColor && path.segments.some(s => s.kind === "cubic"));
    assert.equal(slices.length, 2);
    assert.deepEqual(slices.map(slice => slice.fillColor), [
      { r: 0.309804, g: 0.505882, b: 0.741176 }, { r: 0.752941, g: 0.313725, b: 0.301961 }
    ]);
    for (const [index, slice] of slices.entries()) {
      const center = slice.segments[0], start = slice.segments[1];
      assert.ok(center?.kind === "move" && start?.kind === "line");
      assert.ok(Math.abs(center.x - 287.97) < 0.1, `center x: ${center.x}`);
      assert.ok(Math.abs(page.height - center.y - centerY) < 0.1, `center y: ${page.height - center.y}`);
      assert.ok(Math.abs(Math.hypot(start.x - center.x, start.y - center.y) - radius) < 0.1, "pie radius");
      const angle = Math.atan2(start.y - center.y, start.x - center.x);
      assert.ok(Math.abs(angle - (index === 0 ? Math.PI / 2 : -Math.PI / 6)) < 0.00001, "clockwise 10:20 slices starting at twelve o'clock");
    }
    const text = pdf.extractText();
    if (title === "explicit") assert.ok(text.includes("Pie title"));
    if (title === "automatic") assert.ok(text.includes("SERIES marker"));
    if (legend) {
      assert.ok(text.includes("A") && text.includes("B"));
      const swatches = paths.filter(path => path.fillColor && path.segments.some(s => s.kind === "rect"));
      assert.deepEqual(swatches.map(path => path.fillColor), slices.map(slice => slice.fillColor));
    }
    if (title === "none" && !legend) assert.equal(text.trim(), "");
    assert.deepEqual(await readFuseFile(fs, "/pie.pptx"), input);
  } finally { await fs.destroy(); }
});
