import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

it("retains the real ODS chart gradient and transparency instead of its solid fallback", async () => {
  // LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, chart2/qa/extras/data/ods/testColorGradientWithTransparency.ods
  // SHA256: 0749bf10bb244e29b586aac38daace97a3ee1e414756d5a76fbad7db36ba753f
  const original = readFileSync(new URL("./fixtures/testColorGradientWithTransparency.ods", import.meta.url));
  const pictures: Uint8Array[] = [];
  for (const mode of ["gradient", "solid", "opaque-gradient"]) {
    const entries = readZipArchiveEntries(original);
    const edit = (path: string, from: string, to: string) => entries.set(path, new TextEncoder().encode(new TextDecoder().decode(entries.get(path)!).replace(from, to)));
    // Avoid expanding a million empty rows in a unit test; chart data and styles are untouched.
    edit("content.xml", 'table:number-rows-repeated="1048572"', 'table:number-rows-repeated="20"');
    if (mode === "solid") {
      edit("Object 1/content.xml", 'draw:fill="gradient"', 'draw:fill="solid"');
    }
    if (mode !== "gradient") edit("Object 1/content.xml", 'draw:opacity="60%"', 'draw:opacity="100%"');
    const files = new Map([["/chart.ods", createStoredZipArchive(Object.fromEntries(entries))]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/chart.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/chart.pdf")!);
    const chart = pdf.getPage(0).evaluateDisplayList().images[0]!;
    assert.ok(chart);
    pictures.push(chart.decodedRgba!);
  }
  assert.notDeepEqual(pictures[0], pictures[1], "gradient/alpha must change the rasterized chart");
  let blue = 0, pale = 0, blended = 0;
  const shades = new Set<number>();
  for (let i = 0; i < pictures[1]!.length; i += 4) {
    if (pictures[1]![i] === 0 && pictures[1]![i + 1] === 69 && pictures[1]![i + 2] === 134) {
      blue++;
      shades.add(pictures[2]![i]!);
      if ([0, 1, 2].every(c => Math.abs(pictures[0]![i + c]! - (pictures[2]![i + c]! * 0.6 + 255 * 0.4)) <= 2)) blended++;
      if (pictures[0]![i]! > 180 && pictures[0]![i + 1]! > 190 && pictures[0]![i + 2]! > 200) pale++;
    }
  }
  assert.ok(shades.size > 15, "gradient varies across the bars");
  assert.ok(blended / blue > 0.95, "60% opacity blends gradient pixels with the chart background");
  assert.ok(blue > 1000 && pale / blue > 0.95, "both bars and legend retain pale translucent fills");
});
