import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

// Original area deck independently rendered by LibreOffice WASM 2.7.2:
// A/B, First=10/20 and Second=5/15, filled to zero with both legend labels.
const original = new Uint8Array(readFileSync(new URL("./fixtures/chart-area.pptx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();
function deck(grouping = "standard", blanks = "gap", combination = false) {
  const entries = readZipArchiveEntries(original);
  const series = (name: string, color: string, values: [number, number | string][]) => `<c:ser><c:tx><c:v>${name}</c:v></c:tx><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr><c:cat><c:strLit>${["A", "B", "C", "D", "E"].map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:strLit></c:cat><c:val><c:numLit>${values.map(([i, v]) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numLit></c:val></c:ser>`;
  entries.set("ppt/charts/chart1.xml", encoder.encode(`<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:areaChart><c:grouping val="${grouping}"/>${series("FIRST", "FF0000", [[4, 20], [3, 10], [1, -10], [0, -20]])}${series("SECOND", "00FF00", [[3, -10], [2, ""], [1, 10]])}</c:areaChart>${combination ? "<c:lineChart/>" : ""}<c:valAx><c:scaling><c:min val="-20"/><c:max val="20"/></c:scaling><c:majorUnit val="10"/><c:crossBetween val="midCat"/></c:valAx></c:plotArea><c:legend/><c:dispBlanksAs val="${blanks}"/></c:chart></c:chartSpace>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const variant of ["reference", "gap", "zero"] as const) for (const route of ["command", "file"] as const) {
  it(`renders filled PPTX areas with ordered categories and a numeric baseline (${variant}, ${route})`, async () => {
    const input = variant === "reference" ? original : deck("standard", variant), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/deck.pptx", input);
      let stderr = "";
      const args = ["--headless", "--convert-to", "pdf", "/deck.pptx"];
      const sinks = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } } };
      const result = route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...sinks })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
          ...createCommandArguments(args), stdin: toByteSource(""), ...sinks });
      assert.equal(result.exitCode, 0, stderr);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf")), page = pdf.getPage(0), text = pdf.extractText();
      assert.equal(pdf.pageCount, 1);
      for (const label of variant === "reference" ? ["A", "B", "First", "Second"] : ["A", "B", "C", "D", "E", "FIRST", "SECOND"]) assert.ok(text.includes(label), `${label}: ${text}`);
      const paths = page.evaluateDisplayList().paths;
      const areas = paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "line"));
      assert.equal(areas.length, 2, "two filled polygons, not lines or bars");
      const swatches = paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "rect"));
      assert.deepEqual(swatches.map(path => path.fillColor), areas.map(path => path.fillColor), "legend colors match the series");
      if (variant === "reference") {
        assert.ok(areas[0]!.fillColor!.r > areas[0]!.fillColor!.b, "second series uses the theme's second accent");
        assert.ok(areas[1]!.fillColor!.b > areas[1]!.fillColor!.r, "first series is painted last, in front of the second");
      } else assert.deepEqual(areas.map(path => path.fillColor), [{ r: 0, g: 1, b: 0 }, { r: 1, g: 0, b: 0 }]);
      const polygons = areas.map(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line")).reverse();
      const [first, second] = polygons;
      const base = first![0]!.y, start = first![0]!.x, end = first!.at(-1)!.x;
      assert.ok(end > start);
      for (const polygon of polygons) {
        assert.equal(polygon[0]!.y, base);
        assert.equal(polygon.at(-1)!.y, base, "both series close to the same baseline");
        assert.equal(polygon[0]!.x, start);
        assert.equal(polygon.at(-1)!.x, end, "area spans first through last category");
      }
      if (variant === "reference") {
        assert.equal(first!.length, 4);
        assert.equal(second!.length, 4);
        assert.ok(Math.abs((first![2]!.y - base) / (first![1]!.y - base) - 2) < 0.001);
        assert.ok(Math.abs((second![2]!.y - base) / (second![1]!.y - base) - 3) < 0.001);
        assert.ok(Math.abs((first![1]!.y - base) / (second![1]!.y - base) - 2) < 0.001, "series values are not stacked");
      } else {
        const step = (end - start) / 4, scale = (first!.at(-2)!.y - base) / 20;
        assert.ok(scale > 0);
        for (const [row, values] of [[-20, -10, 0, 10, 20], [0, 10, 0, -10, 0]].entries()) {
          for (const [id, value] of values.entries()) assert.ok(polygons[row]!.some(point => Math.abs(point.x - (start + id * step)) < 0.001 && Math.abs(point.y - (base + value * scale)) < 0.001), `series ${row}, category ${id}: ${value}`);
          const points = polygons[row]!;
          for (let i = 1; i < points.length; i++) assert.ok(points[i]!.x >= points[i - 1]!.x, "cache indices determine order");
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
    } finally { await fs.destroy(); }
  });
}

for (const mode of ["stacked", "percentStacked", "combination", "budget", "cancel"] as const) {
  it(`preserves area source and destination on ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel area export"), previous = encoder.encode("previous PDF");
    const input = deck(mode === "stacked" || mode === "percentStacked" ? mode : "standard", "gap", mode === "combination");
    await writeFuseFile(fs, "/deck.pptx", input); await writeFuseFile(fs, "/deck.pdf", previous);
    const filesystem = new Proxy(fs, { get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof target.publish>>) => { controller.abort(failure); return target.publish!(...args); };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    try {
      let stderr = "";
      const conversion = runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], { filesystem, signal: controller.signal,
        limits: mode === "budget" ? { maxOutputBytes: 10 } : {}, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
      });
      if (mode === "cancel" || mode === "budget") await assert.rejects(conversion, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      else {
        assert.equal((await conversion).exitCode, 1);
        assert.ok(stderr.includes(mode === "combination" ? "Unsupported PPTX combination chart" : "Unsupported PPTX chart type"), stderr);
      }
      assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
      assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
    } finally { await fs.destroy(); }
  });
}
