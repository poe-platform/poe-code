import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/chart-pie.pptx", import.meta.url)));
for (const variant of ["reference", "labels-zero", "all-zero"] as const) it(`renders PPTX pie proportions and ordered categories: ${variant}`, async () => {
  const entries = readZipArchiveEntries(original);
  if (variant !== "reference") {
    const values = variant === "all-zero" ? [0, 0, 0] : [10, 0, 20];
    entries.set("ppt/charts/chart1.xml", new TextEncoder().encode(`<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:pieChart><c:ser><c:cat><c:strLit>${["A", "ZERO", "B"].map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:strLit></c:cat><c:val><c:numLit>${[2, 0, 1].map(i => `<c:pt idx="${i}"><c:v>${values[i]}</c:v></c:pt>`).join("")}</c:numLit></c:val></c:ser><c:dLbls><c:showVal val="1"/><c:showCatName val="1"/><c:showPercent val="1"/></c:dLbls></c:pieChart></c:plotArea><c:legend/></c:chart></c:chartSpace>`));
  }
  const input = variant === "reference" ? original : createStoredZipArchive(Object.fromEntries(entries)), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    let stderr = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf")), page = pdf.getPage(0);
    const slices = page.evaluateDisplayList().paths.filter(path => path.fillColor && path.segments.some(s => s.kind === "cubic"));
    assert.equal(slices.length, variant === "all-zero" ? 0 : 2);
    if (variant !== "all-zero") {
      assert.ok(slices[0]!.fillColor!.b > slices[0]!.fillColor!.r, "category A keeps the first color even with reversed cache order");
      assert.notDeepEqual(slices[0]!.fillColor, slices[1]!.fillColor);
      const raster = decodePngImage(page.renderToPng({scale: 2}));
      const counts = slices.map(slice => {
        const color = slice.fillColor!; let count = 0;
        for (let i = 0; i < raster.data.length; i += 4) if (Math.abs(raster.data[i]! - color.r * 255) < 2 && Math.abs(raster.data[i + 1]! - color.g * 255) < 2 && Math.abs(raster.data[i + 2]! - color.b * 255) < 2) count++;
        return count;
      });
      assert.ok(Math.abs(counts[1]! / counts[0]! - 2) < 0.05, "painted areas follow 10:20");
      for (const slice of slices) for (const segment of slice.segments) if (segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic") {
        assert.ok(segment.x >= 72 && segment.x <= 504);
        assert.ok(segment.y >= page.height - 360 && segment.y <= page.height - 144);
      }
    }
    const text = pdf.extractText();
    if (variant === "reference") assert.ok(text.includes("SERIES marker"));
    else for (const label of variant === "all-zero" ? ["A", "ZERO", "B"] : ["A", "ZERO", "B", "10", "20", "33%", "67%"] ) assert.ok(text.includes(label), `${label}: ${text}`);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
  } finally { await fs.destroy(); }
});

for (const mode of ["budget", "cancel"] as const) it(`preserves pie source and destination on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel pie export"), previous = new TextEncoder().encode("previous PDF");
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
