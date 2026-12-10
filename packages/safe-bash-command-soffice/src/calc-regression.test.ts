import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/data/ods/trendline.ods.
// SHA256: 28809da86da587bad738efbd08fc1c9f50ed1a3df608820463bc341b88f11af4.
const original = readFileSync(new URL("./fixtures/trendline.ods", import.meta.url));

for (const route of ["bytes", "filesystem"]) it(`preserves stored scatter regression curves, equations and legends (${route})`, async t => {
  const entries = readZipArchiveEntries(original);
  entries.set("Object 1/content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("Object 1/content.xml")!)
    .replace('chart:symbol-name="asterisk"', 'chart:symbol-name="square"')));
  const labels: string[] = [], paths: Parameters<PdfPage["drawPath"]>[] = [];
  const drawText = PdfPage.prototype.drawText, drawPath = PdfPage.prototype.drawPath;
  t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
    labels.push(args[0]); return drawText.apply(this, args);
  });
  t.mock.method(PdfPage.prototype, "drawPath", function (this: PdfPage, ...args: Parameters<typeof drawPath>) {
    paths.push(args); return drawPath.apply(this, args);
  });
  const source = createStoredZipArchive(Object.fromEntries(entries));
  const files = new Map([["/chart.ods", source]]), filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/chart.ods", source);
  let stderr = "";
  const args = ["--headless", "--convert-to", "pdf", "/chart.ods"];
  const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
    filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const pdf = PdfDocument.load(route === "bytes" ? files.get("/chart.pdf")! : await readFuseFile(filesystem, "/chart.pdf"));
  assert.equal(pdf.pageCount, 2);
  for (let i = 0; i < 2; i++) assert.equal(pdf.getPage(i).evaluateDisplayList().images.length, 1);
  for (const label of ["col2_poly", "col2_linear", "col2_moving_avg"]) assert.ok(labels.includes(label), `missing ${label}`);
  assert.ok(labels.includes("f(x) = -0.006x^3 - 0.404x^2 + 3.677x - 1.000"), JSON.stringify(labels));
  assert.ok(labels.includes("R^2 = 0.888"), JSON.stringify(labels));
  const linear = labels.find(label => label.startsWith("f(x) = ") && !label.includes("^"))!.slice(7).split("x + ").map(Number);
  assert.ok(Math.abs(linear[0]! + 1 / 7) < 1e-12);
  assert.ok(Math.abs(linear[1]! - 41 / 7) < 1e-12);
  for (const [r, g, b] of [[255, 66, 14], [0, 69, 134], [174, 207, 0]]) {
    const curves = paths.filter(([, options]) => options?.stroke?.r === r! / 255 && options.stroke.g === g! / 255 && options.stroke.b === b! / 255);
    assert.equal(curves.length, 2, "each curve has a plot path and matching legend stroke");
    assert.equal(curves[0]![1]!.strokeWidth, 0.051 * 72 / 2.54);
    assert.deepEqual(curves[1]![1], curves[0]![1]);
  }
});

it("recalculates polynomial and linear fits with degree, intercept and extrapolation settings", async () => {
  const { calcRegression } = await import("./calc-regression.js");
  const x = [1, 2, 3, 4], y = [6, 11, 18, 27]; // x^2 + 2x + 3
  const properties = { "regression-type": "polynomial", "regression-max-degree": "2" };
  const fit = calcRegression(x, y, properties, () => {});
  fit.coefficients!.forEach((value, i) => assert.ok(Math.abs(value - [3, 2, 1][i]!) < 1e-10));
  assert.ok(Math.abs(fit.rSquared! - 1) < 1e-10);
  const changed = calcRegression(x, y.map(v => v + 2), properties, () => {});
  assert.ok(Math.abs(changed.coefficients![0]! - 5) < 1e-10);
  const linear = calcRegression(x, y, { ...properties, "regression-max-degree": "1" }, () => {});
  assert.equal(linear.coefficients!.length, 2);
  assert.ok(linear.rSquared! < 1);
  const forced = calcRegression(x, y, { ...properties, "regression-force-intercept": "true", "regression-intercept-value": "0",
    "regression-extrapolate-backward": "-0.5", "regression-extrapolate-forward": "2" }, () => {});
  assert.equal(forced.coefficients![0], 0);
  assert.equal(forced.points[0]!.x, 1.5);
  assert.equal(forced.points.at(-1)!.x, 6);
  assert.notDeepEqual(forced.coefficients, fit.coefficients);
});

it("aligns moving averages with the last X in each window and responds to period changes", async () => {
  const { calcRegression } = await import("./calc-regression.js");
  const x = [1, 2, 3, 4], y = [2, 4, 9, 11];
  const fit = calcRegression(x, y, { "regression-type": "moving-average", "regression-period": "3" }, () => {});
  assert.deepEqual(fit.points, [{ x: 3, y: 5 }, { x: 4, y: 8 }]);
  const changed = calcRegression(x, y, { "regression-type": "moving-average", "regression-period": "2" }, () => {});
  assert.deepEqual(changed.points, [{ x: 2, y: 3 }, { x: 3, y: 6.5 }, { x: 4, y: 10 }]);
});

it("rejects unsupported, nonfinite and underdetermined regressions instead of silently dropping them", async () => {
  const { calcRegression } = await import("./calc-regression.js");
  for (const properties of [
    { "regression-type": "exponential" },
    { "regression-type": "polynomial", "regression-max-degree": "Infinity" },
    { "regression-type": "polynomial", "regression-max-degree": "3" },
    { "regression-type": "moving-average", "regression-period": "0" },
    { "regression-type": "linear", "regression-extrapolate-forward": "NaN" }
  ]) assert.throws(() => calcRegression([1, 2], [3, 4], properties, () => {}), /Calc regression/);
  assert.throws(() => calcRegression([1, 1], [3, 4], { "regression-type": "linear" }, () => {}), /Calc regression/);
  assert.throws(() => calcRegression([1, 2], [3, 4], { "regression-type": "linear" }, () => { throw new Error("work limit"); }), /work limit/);
});

it("keeps the no-curves control marker-only and recalculates equations from changed sheet values", async t => {
  const labels: string[] = [], paths: Parameters<PdfPage["drawPath"]>[] = [];
  const drawText = PdfPage.prototype.drawText, drawPath = PdfPage.prototype.drawPath;
  t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
    labels.push(args[0]); return drawText.apply(this, args);
  });
  t.mock.method(PdfPage.prototype, "drawPath", function (this: PdfPage, ...args: Parameters<typeof drawPath>) {
    paths.push(args); return drawPath.apply(this, args);
  });
  for (const mode of ["none", "changed", "hidden-equations"]) {
    labels.length = 0; paths.length = 0;
    const entries = readZipArchiveEntries(original);
    let xml = new TextDecoder().decode(entries.get("Object 1/content.xml")!).replace('chart:symbol-name="asterisk"', 'chart:symbol-name="square"');
    if (mode === "none") {
      while (xml.includes("<chart:regression-curve")) {
        const start = xml.indexOf("<chart:regression-curve"), openingEnd = xml.indexOf(">", start);
        const end = xml[openingEnd - 1] === "/" ? openingEnd + 1 : xml.indexOf("</chart:regression-curve>", openingEnd) + "</chart:regression-curve>".length;
        xml = xml.slice(0, start) + xml.slice(end);
      }
    }
    if (mode === "hidden-equations") xml = xml.replaceAll('chart:display-equation="true"', 'chart:display-equation="false"')
      .replaceAll('chart:display-r-square="true"', 'chart:display-r-square="false"');
    if (mode === "changed") entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")!)
      .replaceAll('office:value="7"', 'office:value="14"')));
    entries.set("Object 1/content.xml", new TextEncoder().encode(xml));
    const files = new Map([["/chart.ods", createStoredZipArchive(Object.fromEntries(entries))]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/chart.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/chart.pdf")!);
    assert.equal(pdf.pageCount, 2);
    const curves = paths.filter(([, options]) => options?.strokeWidth === 0.051 * 72 / 2.54);
    assert.equal(curves.length, mode === "none" ? 0 : 6);
    assert.equal(labels.includes("col2_poly"), mode !== "none");
    assert.equal(labels.some(label => label.startsWith("f(x) =")), mode === "changed");
    assert.equal(labels.some(label => label.startsWith("R^2 =")), mode === "changed");
    assert.ok(!labels.includes("f(x) = -0.006x^3 - 0.404x^2 + 3.677x - 1.000"));
    const csv = await runSofficeCli(["--convert-to", "csv", "/chart.ods"], files);
    assert.equal(csv.exitCode, 0, csv.stderr);
    const reference = new Map([["/original.ods", original]]);
    assert.equal((await runSofficeCli(["--convert-to", "csv", "/original.ods"], reference)).exitCode, 0);
    if (mode !== "changed") assert.deepEqual(files.get("/chart.csv"), reference.get("/original.csv"), "all sheet values are preserved");
    else assert.notDeepEqual(files.get("/chart.csv"), reference.get("/original.csv"));
  }
});
