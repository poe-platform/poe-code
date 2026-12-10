import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/data/ods/axis_number_format.ods.
// SHA256: e212bd68734882c97d11375d6c2e4ed2253a019539d0fc2d1f98e05bb5bf8967.
const original = readFileSync(new URL("./fixtures/axis_number_format.ods", import.meta.url));

for (const route of ["bytes", "filesystem"]) for (const lastX of [3, 9]) {
  it(`prints XY scatter domains, square markers and formatted axes (${route}, X=1,2,${lastX})`, async t => {
    const entries = readZipArchiveEntries(original);
    if (lastX !== 3) entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")!)
      .replace('office:value="3" calcext:value-type="float"', `office:value="${lastX}" calcext:value-type="float"`)));
    const source = createStoredZipArchive(Object.fromEntries(entries));
    const labels: string[] = [];
    const drawText = PdfPage.prototype.drawText;
    t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
      if (this.width < 500) labels.push(args[0]);
      return drawText.apply(this, args);
    });
    const files = new Map([["/chart.ods", source]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/chart.ods", source);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "/chart.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "bytes" ? files.get("/chart.pdf")! : await readFuseFile(filesystem, "/chart.pdf"));
    assert.equal(pdf.getPageCount(), 2, "stored chart placement must retain horizontal pagination");
    for (let i = 0; i < 2; i++) assert.equal(pdf.getPage(i).evaluateDisplayList().images.length, 1);
    assert.ok(labels.includes("2.00E+000"), "X axis uses its explicit scientific format");
    assert.ok(labels.includes("$2") && labels.includes("$4"), "Y axis uses source-linked currency");
    assert.ok(labels.includes("$0") && labels.includes("$5"), "automatic Y scale matches Calc");

    const chart = pdf.getPage(0).evaluateDisplayList().images[0]!;
    const pixels = chart.decodedRgba!, columns: number[] = [];
    // The legend is outside the plot. Count blue pixels in each plot column:
    // three separated square runs are required, with no connecting line.
    for (let x = 0; x < chart.width * 0.9; x++) {
      let count = 0;
      for (let y = 0; y < chart.height; y++) {
        const offset = (y * chart.width + x) * 4;
        if (pixels[offset] === 0 && pixels[offset + 1] === 69 && pixels[offset + 2] === 134) count++;
      }
      columns.push(count);
    }
    const runs: { start: number; end: number; height: number }[] = [];
    for (let x = 0; x < columns.length; x++) if (columns[x]) {
      if (!columns[x - 1]) runs.push({ start: x, end: x, height: columns[x]! });
      else runs[runs.length - 1]!.end = x;
    }
    assert.equal(runs.length, 3, "three disconnected square markers");
    for (const run of runs) {
      assert.ok(Math.abs(run.end - run.start + 1 - run.height) <= 1, "marker is square");
      assert.ok(run.height >= 13 && run.height <= 15, "marker retains its 0.25cm size at 2x scale");
    }
    const centers = runs.map(run => (run.start + run.end) / 2);
    const fraction = (centers[1]! - centers[0]!) / (centers[2]! - centers[0]!);
    assert.ok(Math.abs(fraction - 1 / (lastX - 1)) < 0.01, "X positions follow numeric domains, not category indices");
    for (const [index, run] of runs.entries()) {
      const ys: number[] = [], x = Math.round((run.start + run.end) / 2);
      for (let y = 0; y < chart.height; y++) {
        const offset = (y * chart.width + x) * 4;
        if (pixels[offset] === 0 && pixels[offset + 1] === 69 && pixels[offset + 2] === 134) ys.push(y);
      }
      const center = (ys[0]! + ys[ys.length - 1]!) / 2;
      const expected = (0.379 + 7.794 * (1 - (index + 2) / 5)) * 72 / 2.54 * 2;
      assert.ok(Math.abs(center - expected) < 2, "Y positions follow values 2, 3, 4 within the stored coordinate region");
    }
  });
}

it("takes linked Y formatting from source cells instead of the saved chart format", async t => {
  const entries = readZipArchiveEntries(original);
  entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")!)
    .replaceAll(">$</number:currency-symbol>", ">USD </number:currency-symbol>")));
  const labels: string[] = [], drawText = PdfPage.prototype.drawText;
  t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
    if (this.width < 500) labels.push(args[0]);
    return drawText.apply(this, args);
  });
  const files = new Map([["/chart.ods", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/chart.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(labels.includes("USD 2") && labels.includes("USD 4"));
  assert.ok(!labels.includes("$2"));
});

it("keeps unsupported chart types explicit and preserves an existing PDF", async () => {
  const entries = readZipArchiveEntries(original);
  entries.set("Object 1/content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("Object 1/content.xml")!)
    .replaceAll("chart:scatter", "chart:bubble")));
  const existing = new Uint8Array([1, 2, 3]);
  const files = new Map([["/chart.ods", createStoredZipArchive(Object.fromEntries(entries))], ["/chart.pdf", existing]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/chart.ods"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported Calc chart type"));
  assert.deepEqual(files.get("/chart.pdf"), existing);
});

// Same LibreOffice revision and license as above, axis-numformats-linked.ods.
// SHA256: 0acdb38054b314e9d835ed117768ce2dfb842516ad46039ed1e73774dfe40088.
const connected = readFileSync(new URL("./fixtures/axis-numformats-linked.ods", import.meta.url));
for (const route of ["bytes", "filesystem"]) for (const middleX of [2, 9]) {
  it(`connects scatter squares in data order with numeric X positions (${route}, X=1,${middleX},3)`, async t => {
    const entries = readZipArchiveEntries(connected);
    if (middleX !== 2) entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")!)
      .replace('office:value="2" calcext:value-type="percentage"', `office:value="${middleX}" calcext:value-type="percentage"`)));
    const paths: Parameters<PdfPage["drawPath"]>[] = [], markers: Parameters<PdfPage["drawRect"]>[0][] = [], labels: string[] = [];
    const drawPath = PdfPage.prototype.drawPath, drawRect = PdfPage.prototype.drawRect, drawText = PdfPage.prototype.drawText;
    t.mock.method(PdfPage.prototype, "drawPath", function (this: PdfPage, ...args: Parameters<typeof drawPath>) {
      paths.push(args);
      return drawPath.apply(this, args);
    });
    t.mock.method(PdfPage.prototype, "drawRect", function (this: PdfPage, ...args: Parameters<typeof drawRect>) {
      if (args[0].width === 0.25 * 72 / 2.54) markers.push(args[0]);
      return drawRect.apply(this, args);
    });
    t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
      labels.push(args[0]);
      return drawText.apply(this, args);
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
    assert.ok(labels.includes("200%") && labels.includes("2.00 "), `axis number formats are retained: ${JSON.stringify(labels)}`);
    assert.equal(markers.length, 4, "three plot markers and one legend marker");
    markers.pop();
    const blue = { r: 0, g: 69 / 255, b: 134 / 255 };
    const lines = paths.filter(([, options]) => options?.stroke?.b === blue.b);
    assert.equal(lines.length, 2, "plot connection and legend stroke");
    assert.deepEqual(lines[1]![1], lines[0]![1], "legend uses the plot stroke color and width");
    const [segments, options] = lines[0]!;
    assert.equal(options!.strokeWidth, 0.08 * 72 / 2.54);
    assert.deepEqual(options!.stroke, blue);
    assert.deepEqual(segments, markers.map((marker, i) => ({ kind: i ? "line" : "move", x: marker.x + marker.width / 2, y: marker.y + marker.height / 2 })));
    for (const marker of markers) {
      assert.equal(marker.height, 0.25 * 72 / 2.54);
      assert.deepEqual(marker.fill, blue);
    }
    assert.ok(Math.abs((markers[1]!.x - markers[0]!.x) / (markers[2]!.x - markers[0]!.x) - (middleX - 1) / 2) < 1e-10,
      "connecting path follows numeric domains in source order, including backward segments");
  });
}

for (const stroke of ["solid", "none"]) it(`renders the scatter legend with its ${stroke} series stroke`, async () => {
  const entries = readZipArchiveEntries(connected);
  entries.set("Object 1/content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("Object 1/content.xml")!)
    .replace('svg:stroke-width="0.08cm"', `draw:stroke="${stroke}" svg:stroke-width="0.08cm"`)));
  const files = new Map([["/chart.ods", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/chart.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/chart.pdf")!);
  assert.equal(pdf.pageCount, 2);
  const chart = pdf.getPage(1).evaluateDisplayList().images[0]!;
  const left = 13.28 * 72 / 2.54 * 2, centerY = (4.201 * 72 / 2.54 + 2) * 2;
  const blue = (x: number, y: number) => {
    const offset = (Math.round(y) * chart.width + Math.round(x)) * 4;
    return chart.decodedRgba![offset] === 0 && chart.decodedRgba![offset + 1] === 69 && chart.decodedRgba![offset + 2] === 134;
  };
  assert.equal(blue(left + 2, centerY), stroke === "solid", "connecting stroke extends left of the square");
  assert.equal(blue(left + 34, centerY), stroke === "solid", "connecting stroke extends right of the square");
  assert.ok(blue(left + 18, centerY - 5), "square marker is centered on the stroke");
  assert.ok(!blue(left + 2, centerY - 5), "stroke is thinner than the marker");
});

// Same LibreOffice revision and license as above, trendline.ods.
// SHA256: 28809da86da587bad738efbd08fc1c9f50ed1a3df608820463bc341b88f11af4.
const asterisks = readFileSync(new URL("./fixtures/trendline.ods", import.meta.url));
for (const curves of [true, false]) for (const lastX of [7, 10]) {
  it(`prints seven asterisks and their legend through both APIs (curves=${curves}, last X=${lastX})`, async () => {
    const entries = readZipArchiveEntries(asterisks);
    if (curves) {
      // Keep the linear curve distinct from the blue marker pixels counted below.
      const xml = new TextDecoder().decode(entries.get("Object 1/content.xml")!);
      const start = xml.indexOf('style:name="ch9"'), end = xml.indexOf("</style:style>", start);
      entries.set("Object 1/content.xml", new TextEncoder().encode(xml.slice(0, start)
        + xml.slice(start, end).replace('svg:stroke-color="#004586"', 'svg:stroke-color="#ff00ff"') + xml.slice(end)));
    }
    if (!curves) {
      let xml = new TextDecoder().decode(entries.get("Object 1/content.xml")!);
      while (xml.includes("<chart:regression-curve")) {
        const start = xml.indexOf("<chart:regression-curve"), end = xml.indexOf(">", start);
        const after = xml[end - 1] === "/" ? end + 1 : xml.indexOf("</chart:regression-curve>", end) + "</chart:regression-curve>".length;
        xml = xml.slice(0, start) + xml.slice(after);
      }
      entries.set("Object 1/content.xml", new TextEncoder().encode(xml));
    }
    if (lastX !== 7) {
      const xml = new TextDecoder().decode(entries.get("content.xml")!);
      const at = xml.lastIndexOf('office:value="7"');
      entries.set("content.xml", new TextEncoder().encode(xml.slice(0, at) + xml.slice(at).replace('office:value="7"', `office:value="${lastX}"`)));
    }
    const source = createStoredZipArchive(Object.fromEntries(entries));
    let reference: Uint8Array | undefined;
    for (const route of ["bytes", "filesystem"]) {
      const files = new Map([["/chart.ods", source]]), filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/chart.ods", source);
      let stderr = "";
      const args = ["--headless", "--convert-to", "pdf", "/chart.ods"];
      const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
        filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "bytes" ? files.get("/chart.pdf")! : await readFuseFile(filesystem, "/chart.pdf");
      if (reference) assert.deepEqual(output, reference, "both APIs render identical output");
      reference = output;
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 2);
      const chart = pdf.getPage(0).evaluateDisplayList().images[0]!;
      const pixels = chart.decodedRgba!;
      const runs: { left: number; right: number; top: number; bottom: number; count: number }[] = [];
      for (let x = 0; x < chart.width; x++) {
        const ys: number[] = [];
        for (let y = 0; y < chart.height; y++) {
          const offset = (y * chart.width + x) * 4;
          if (pixels[offset + 2]! - pixels[offset]! > 40 && pixels[offset + 1]! - pixels[offset]! > 10) ys.push(y);
        }
        if (!ys.length) continue;
        let run = runs.at(-1);
        if (!run || run.right !== x - 1) { run = { left: x, right: x, top: chart.height, bottom: 0, count: 0 }; runs.push(run); }
        run.right = x; run.top = Math.min(run.top, ys[0]!); run.bottom = Math.max(run.bottom, ys.at(-1)!); run.count += ys.length;
      }
      assert.equal(runs.length, 8, "seven separate plot markers and one legend marker");
      for (const run of runs) {
        const width = run.right - run.left + 1, height = run.bottom - run.top + 1;
        assert.ok(width >= 10 && width <= 12 && height >= 10 && height <= 12, `0.2cm marker dimensions at 2x scale: ${JSON.stringify(run)}`);
        assert.ok(run.count < width * height / 2, "asterisk has open spaces between its arms, unlike a square");
      }
      const centers = runs.map(run => ({ x: (run.left + run.right) / 2, y: (run.top + run.bottom) / 2 }));
      for (const [i, value] of [7, 3, 4, 7, 7, 7, 2].entries()) {
        assert.ok(Math.abs((centers[i]!.x - centers[0]!.x) / (centers[6]!.x - centers[0]!.x) - (i === 6 ? 1 : i / (lastX - 1))) < 0.01, "numeric X spacing");
        const expectedY = (1.418 + 10.829 * (1 - value / 8)) * 72 / 2.54 * 2;
        assert.ok(Math.abs(centers[i]!.y - expectedY) < 2, "numeric Y placement");
      }
    }
  });
}
