import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/chart-doughnut.pptx", import.meta.url)));
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
for (const variant of ["reference", "hole-75", "zero", "missing", "blank", "all-zero"] as const) it(`renders PPTX doughnut geometry and legend: ${variant}`, async () => {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  const serialize = (node: XmlElement, numeric = false): string => {
    numeric ||= node.localName === "numCache";
    if (node.localName === "holeSize" && variant === "hole-75") return '<c:holeSize val="75"/>';
    if (numeric && node.localName === "pt" && (variant === "all-zero" || node.attributes.some(a => a.name === "idx" && a.value === "0"))) {
      if (variant === "missing") return "";
      if (["zero", "blank", "all-zero"].includes(variant)) return `<c:pt idx="${node.attributes.find(a => a.name === "idx")!.value}"><c:v>${variant === "blank" ? "" : "0"}</c:v></c:pt>`;
    }
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}>${node.content.map(c => c.kind === "element" ? serialize(c, numeric) : escape(c.text)).join("")}</${node.name}>`;
  };
  entries.set(path, new TextEncoder().encode(serialize(parseXml(new TextDecoder().decode(entries.get(path)!)))));
  const input = variant === "reference" ? original : createStoredZipArchive(Object.fromEntries(entries));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    let stderr = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/deck.pptx"], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/deck.pdf")), page = pdf.getPage(0), paths = page.evaluateDisplayList().paths;
    const slices = paths.filter(p => p.fillColor && p.segments.some(s => s.kind === "cubic"));
    const twoSlices = variant === "reference" || variant === "hole-75";
    assert.equal(slices.length, variant === "all-zero" ? 0 : twoSlices ? 2 : 1);
    const swatches = paths.filter(p => p.fillColor && p.segments.some(s => s.kind === "rect"));
    assert.equal(swatches.length, 2);
    assert.ok(pdf.extractText().includes("A") && pdf.extractText().includes("B"));
    assert.deepEqual(slices.map(s => s.fillColor), variant === "all-zero" ? [] : twoSlices ? swatches.map(s => s.fillColor) : [swatches[1]!.fillColor]);
    if (twoSlices) {
      // Both slices start at the inner radius, then travel clockwise outside
      // and counterclockwise inside. Their common center follows from the
      // twelve-o'clock radial edge and the authored inner/outer ratio.
      const inner = slices[0]!.segments[0], outer = slices[0]!.segments[1];
      assert.ok(inner?.kind === "move" && outer?.kind === "line");
      const ratio = variant === "hole-75" ? 0.75 : 0.5;
      const radius = (outer.y - inner.y) / (1 - ratio), cx = outer.x, cy = outer.y - radius;
      assert.ok(radius > 0);
      for (const slice of slices) {
        const radii = slice.segments.filter(s => s.kind === "cubic").map(s => Math.hypot(s.x - cx, s.y - cy));
        assert.ok(radii.some(r => Math.abs(r - radius * ratio) < 0.01), "authored inner radius");
        assert.ok(radii.every(r => Math.min(Math.abs(r - radius), Math.abs(r - radius * ratio)) < 0.01));
      }
      const second = slices[1]!.segments[1];
      assert.ok(second?.kind === "line");
      assert.ok(Math.abs(Math.atan2(second.y - cy, second.x - cx) + Math.PI / 6) < 0.00001, "first slice spans 120 degrees");
      const raster = decodePngImage(page.renderToPng({ scale: 2 }));
      const center = (Math.round((page.height - cy) * 2) * raster.width + Math.round(cx * 2)) * 4;
      assert.ok(raster.data[center + 3] === 0 || raster.data.slice(center, center + 3).every(c => c > 250), "hole is unpainted");
      const counts = slices.map(slice => {
        const c = slice.fillColor!; let count = 0;
        for (let i = 0; i < raster.data.length; i += 4) if (Math.abs(raster.data[i]! - c.r * 255) < 2 && Math.abs(raster.data[i + 1]! - c.g * 255) < 2 && Math.abs(raster.data[i + 2]! - c.b * 255) < 2) count++;
        return count;
      });
      assert.ok(Math.abs(counts[1]! / counts[0]! - 2) < 0.08, "painted proportions are 1:2");
    }
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
  } finally { await fs.destroy(); }
});

for (const mode of ["budget", "cancel"] as const) it(`preserves doughnut source and destination on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel doughnut export"), previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/deck.pptx", original);
  await writeFuseFile(fs, "/deck.pdf", previous);
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof target.publish>>) => { controller.abort(failure); return target.publish!(...args); };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], { filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), original);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
  } finally { await fs.destroy(); }
});
