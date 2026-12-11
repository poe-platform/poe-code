import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Original generated column-chart deck; LibreOffice WASM 2.7.2 renders A/B,
// ticks 0..25 and SERIES marker inside the 72,144,432,216 point slide frame.
const original = new Uint8Array(readFileSync(new URL("./fixtures/presentation-chart.pptx", import.meta.url)));
const encode = new TextEncoder(), decode = new TextDecoder();

for (const horizontal of [false, true]) for (const route of ["map", "file", "command"] as const) {
  const original = new Uint8Array(readFileSync(new URL(horizontal ? "./fixtures/chart-horizontal-bars.pptx" : "./fixtures/presentation-chart.pptx", import.meta.url)));
  it(`renders the referenced PPTX ${horizontal ? "horizontal bar" : "column"} chart at its source placement (${route})`, async () => {
    const fs = createMemoryFuseFileSystem(), files = new Map([["/presentation-chart.pptx", original]]);
    await writeFuseFile(fs, "/presentation-chart.pptx", original);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/presentation-chart.pptx"];
    let stderr = "";
    const sinks = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += decode.decode(bytes); } } };
    try {
      const result = route === "map" ? await runSofficeCli(args, files) : route === "file"
        ? await runSofficeFileCli(args, { filesystem: fs, ...sinks })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
          ...createCommandArguments(args), stdin: toByteSource(""), ...sinks });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "map" ? files.get("/output/presentation-chart.pdf")! : await readFuseFile(fs, "/output/presentation-chart.pdf"));
      assert.equal(pdf.pageCount, 1);
      const text = pdf.extractText();
      for (const label of ["A", "B", "10", "20", "SERIES marker"]) assert.ok(text.includes(label), `missing ${label}: ${text}`);
      assert.equal(text.split("SLIDE marker").length - 1, horizontal ? 0 : 1, "slide text must not be duplicated");
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.ok(display.paths.length >= 2, "chart bars must be painted, not just extracted as text");
      const bars = display.paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r);
      assert.equal(bars.length, 2, "one column per cached value");
      const heights = bars.map(path => {
        const rectangle = path.segments.find(segment => segment.kind === "rect");
        assert.ok(rectangle);
        assert.ok(rectangle.x >= 72 && rectangle.x + rectangle.width <= 504);
        assert.ok(rectangle.y >= page.height - 360 && rectangle.y + rectangle.height <= page.height - 144);
        return horizontal ? rectangle.width : rectangle.height;
      });
      assert.ok(Math.abs(heights[1]! / heights[0]! - 2) < 0.001, "20 is twice the length of 10");
      assert.deepEqual(await readFuseFile(fs, "/presentation-chart.pptx"), original);
      assert.deepEqual(files.get("/presentation-chart.pptx"), original);
    } finally { await fs.destroy(); }
  });
}

for (const problem of ["missing relationship", "missing part", "external relationship"] as const)
  for (const existing of [false, true]) it(`fails atomically for ${problem} (existing: ${existing})`, async () => {
    const entries = readZipArchiveEntries(original), relPath = "ppt/slides/_rels/slide1.xml.rels";
    if (problem === "missing relationship") entries.delete(relPath);
    if (problem === "missing part") entries.delete("ppt/charts/chart1.xml");
    if (problem === "external relationship") entries.set(relPath, encode.encode(decode.decode(entries.get(relPath)).replace('Target="../charts/chart1.xml"', 'Target="https://example.invalid/chart.xml" TargetMode="External"')));
    const input = createStoredZipArchive(Object.fromEntries(entries)), previous = encode.encode("previous PDF"), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/deck.pptx", input);
    await mkdirFusePath(fs, "/output");
    if (existing) await writeFuseFile(fs, "/output/deck.pdf", previous);
    let stderr = "";
    try {
      const result = await runSofficeFileCli(["--convert-to", "pdf", "--outdir", "/output", "/deck.pptx"], {
        filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
      });
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("Missing referenced PPTX chart"), stderr);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode.decode(entry.name)), existing ? ["deck.pdf"] : []);
      if (existing) assert.deepEqual(await readFuseFile(fs, "/output/deck.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode.decode(entry.name)).sort(), ["deck.pptx", "output"]);
    } finally { await fs.destroy(); }
  });

it("keeps ordinary table and picture controls alongside a moved chart", async () => {
  const entries = readZipArchiveEntries(original), path = "ppt/slides/slide1.xml";
  const slide = decode.decode(entries.get(path)).replace('x="914400" y="1828800"', 'x="1828800" y="2743200"');
  const controls = '<p:pic><p:spPr><a:xfrm><a:off x="6350000" y="1270000"/><a:ext cx="635000" cy="635000"/></a:xfrm></p:spPr><a:blip r:embed="image"/></p:pic>' +
    '<p:graphicFrame><p:xfrm><a:off x="6350000" y="2540000"/><a:ext cx="1270000" cy="635000"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>TABLE control</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>';
  entries.set(path, encode.encode(slide.replace('</p:spTree>', controls + '</p:spTree>')));
  const rels = "ppt/slides/_rels/slide1.xml.rels";
  entries.set(rels, encode.encode(decode.decode(entries.get(rels)).replace('</Relationships>', '<Relationship Id="image" Target="../media/control.png"/></Relationships>')));
  entries.set("ppt/media/control.png", encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)}));
  const files = new Map([["/deck.pptx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/deck.pptx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/deck.pdf")!), display = pdf.getPage(0).evaluateDisplayList();
  for (const marker of ["SLIDE marker", "SERIES marker", "TABLE control"]) assert.equal(pdf.extractText().split(marker).length - 1, 1, marker);
  assert.equal(display.images.length, 1);
  const bars = display.paths.filter(path => path.fillColor && path.fillColor.b > path.fillColor.r + 0.1);
  assert.equal(bars.length, 2);
  for (const bar of bars) {
    const rectangle = bar.segments.find(segment => segment.kind === "rect");
    assert.ok(rectangle);
    assert.ok(rectangle.x >= 144 && rectangle.x + rectangle.width <= 576);
    assert.ok(rectangle.y >= pdf.getPage(0).height - 432 && rectangle.y + rectangle.height <= pdf.getPage(0).height - 216);
  }
});

it("requires async rendering instead of silently dropping charts in the sync adapter", () => {
  const previous = encode.encode("previous PDF"), files = new Map([["/deck.pptx", original], ["/deck.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/deck.pptx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous"), result.stderr);
  assert.deepEqual(files.get("/deck.pdf"), previous);
});

for (const mode of ["budget", "cancel"] as const) it(`preserves source and destination on chart ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel chart export"), previous = encode.encode("previous PDF");
  await writeFuseFile(fs, "/deck.pptx", original); await writeFuseFile(fs, "/deck.pdf", previous);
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
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode.decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
  } finally { await fs.destroy(); }
});

for (const horizontal of [false, true]) it(`renders negative and multiple series with a shared zero baseline (horizontal: ${horizontal})`, async () => {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  let xml = decode.decode(entries.get(path));
  const start = xml.indexOf("<c:ser>"), end = xml.indexOf("</c:ser>") + "</c:ser>".length;
  const series = xml.slice(start, end);
  xml = xml.slice(0, start) + series.replace("<c:v>10</c:v>", "<c:v>-10</c:v>") +
    series.replace('val="0"', 'val="1"').replace("SERIES marker", "SECOND marker") + xml.slice(end);
  if (horizontal) xml = xml.replace('val="col"', 'val="bar"');
  entries.set(path, encode.encode(xml));
  const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/deck.pptx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/deck.pptx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/deck.pdf")!);
  const bars = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor &&
    (path.fillColor.b > path.fillColor.r || path.fillColor.r > path.fillColor.b))
    .map(path => { const rect = path.segments.find(segment => segment.kind === "rect"); assert.ok(rect); return rect; });
  assert.equal(bars.length, 4);
  const [negative, positive, other] = bars;
  const base = horizontal ? negative!.x + negative!.width : negative!.y + negative!.height;
  assert.ok(Math.abs(base - (horizontal ? positive!.x : positive!.y)) < 0.001);
  assert.ok(Math.abs(base - (horizontal ? other!.x : other!.y)) < 0.001);
  assert.ok(Math.abs((horizontal ? positive!.width / negative!.width : positive!.height / negative!.height) - 2) < 0.001);
  assert.ok(horizontal ? negative!.y + negative!.height <= other!.y : negative!.x + negative!.width <= other!.x);
  for (const label of ["A", "B", "-10", "20"]) assert.ok(pdf.extractText().includes(label));
  assert.deepEqual(files.get("/deck.pptx"), input);
});
