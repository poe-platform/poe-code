import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import composed from "./fixtures/docx-background-wrap-space/composed-metrics.json" with {type: "json"};

// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2 (wrapper b72a3d5,
// self-reported core d1c9e0e4). Bounds use PDF coordinates; tolerate 0.06pt
// reference rounding, but compare our glyph positions within 1e-9pt across controls.
const cases = {
  auto: {bounds: [[128.7, 706.25, 252.65, 720], [90, 690.35, 172.65, 704.1]],
    lines: ["Before HH HH HH HH HH HH", "HH HH HH HH  After", "Second body paragraph."], baselines: [708.75, 692.9, 667.05]},
  explicit: {bounds: [[128.7, 706.25, 166.65, 720], [90, 690.35, 131.35, 704.1]],
    lines: ["Before HH HH", "HH HH  After", "Second body paragraph."], baselines: [708.75, 692.9, 667.05]},
  single: {bounds: [[128.7, 706.25, 170.05, 720]],
    lines: ["Before HH HH  After", "Second body paragraph."], baselines: [708.75, 682.9]}
};
const near = (actual: number, expected: number, tolerance = 0.06) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

// Expanded recorded WASM controls: 50/150% scale and -20/+40 twip tracking.
// Tracking accumulates up to 0.20pt of existing device rounding across a line;
// the unshaded controls below still require unchanged geometry within 1e-9pt.
// Both renderers cover every sample; shared async entry points keep scale/tracking controls.
for (const route of ["command", "file", "async", "sync"])
for (const sample of composed.filter(value => route === "command" || route === "sync" || ["shading-auto-scale150", "highlight-explicit-trackneg"].includes(value.name)))
it(`retains physical wrap-space coverage: ${sample.name} (${route})`, async () => {
  const page = (await convert(sample.name, route))!;
  const plain = (await convert(`plain-${sample.name.slice(sample.name.indexOf("-") + 1)}`, route))!;
  assert.equal(page.glyphs.length, plain.glyphs.length);
  page.glyphs.forEach((glyph, index) => {
    const control = plain.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontSize, glyph.color], [control.unicode, control.fontSize, control.color]);
    [...glyph.matrix, glyph.advanceWidth, glyph.baselineY].forEach((value, coordinate) =>
      near(value, [...control.matrix, control.advanceWidth, control.baselineY][coordinate]!, 1e-9));
  });
  assert.equal(plain.paths.length, 0);
  const glyphs = page.glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.length, sample.glyphs.length);
  glyphs.forEach((glyph, index) => {
    const [character, x, y] = sample.glyphs[index]!;
    assert.equal(glyph.unicode, character);
    // The buffered renderer collapses the two spaces before After; keep that
    // unrelated neighbor offset out of the background-coverage regression.
    if (route !== "sync" || character === "H") near(glyph.matrix[4], x as number, 0.22);
    near(glyph.baselineY, y as number, 0.001);
  });
  const rectangles = page.paths.flatMap(path => {
    assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
    return path.segments.flatMap(segment => segment.kind === "rect" ? [segment] : []);
  });
  assert.equal(new Set(rectangles.map(rect => rect.y)).size, sample.bounds.length);
  for (const [left, bottom, right, top] of sample.bounds) {
    const row = rectangles.filter(rect => Math.abs(rect.y - bottom!) < 0.06).sort((a, b) => a.x - b.x);
    assert.ok(row.length);
    near(row[0]!.x, left!);
    let end = row[0]!.x;
    for (const rect of row) {
      assert.ok(rect.x <= end + 0.001, "continuous background union");
      near(rect.y + rect.height, top!);
      end = Math.max(end, rect.x + rect.width);
    }
    near(end, right!, sample.name.includes("track") ? 0.22 : 0.06);
  }
});

async function convert(name: string, route: string, failure?: "cancellation" | "output limit") {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-background-wrap-space/${name}.docx`, import.meta.url)));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() { if (failure === "cancellation") controller.abort(); }},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const execute = async () => route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else {
      const result = await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (failure) { assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous); return; }
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

for (const route of ["command", "sync"]) for (const [layout, expected] of Object.entries(cases))
it(`retains body break-space backgrounds at ${layout} wraps (${route})`, async () => {
  const plain = (await convert(`none-${layout}`, route))!;
  assert.equal(plain.paths.length, 0);
  const baselines = [...new Set(plain.glyphs.map(g => g.baselineY))];
  assert.equal(baselines.length, expected.baselines.length);
  baselines.forEach((baseline, index) => {
    near(baseline, expected.baselines[index]!, 0.001);
    const line = plain.glyphs.filter(g => g.baselineY === baseline);
    assert.deepEqual(line.map(g => g.unicode).join("").split(" ").filter(Boolean), expected.lines[index]!.split(" ").filter(Boolean));
    near(line[0]!.matrix[4], 90.1, 0.001);
  });
  for (const background of ["shading", "highlight"]) {
    const page = (await convert(`${background}-${layout}`, route))!;
    assert.equal(page.glyphs.length, plain.glyphs.length, "background paint must not add text");
    page.glyphs.forEach((glyph, index) => {
      const control = plain.glyphs[index]!;
      assert.equal(glyph.unicode, control.unicode);
      assert.equal(glyph.fontSize, control.fontSize);
      assert.deepEqual(glyph.color, control.color);
      near(glyph.baselineY, control.baselineY, 1e-9);
      near(glyph.advanceWidth, control.advanceWidth, 1e-9);
      glyph.matrix.forEach((value, coordinate) => near(value, control.matrix[coordinate]!, 1e-9));
    });
    const rectangles = page.paths.map(path => {
      assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
      assert.equal(path.segments.length, 1);
      const rect = path.segments[0]!;
      assert.equal(rect.kind, "rect");
      if (rect.kind !== "rect") throw new Error("expected background rectangle");
      return [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height];
    });
    assert.equal(new Set(rectangles.map(rect => rect[1])).size, expected.bounds.length);
    for (const bounds of expected.bounds) {
      const row = rectangles.filter(rect => Math.abs(rect[1]! - bounds[1]!) < 0.06).sort((a, b) => a[0]! - b[0]!);
      assert.ok(row.length > 0);
      let right = row[0]![0]!;
      near(right, bounds[0]!);
      for (const rect of row) {
        near(rect[0]!, right, 0.001); // Continuous union, independent of paint batching.
        near(rect[1]!, bounds[1]!); near(rect[3]!, bounds[3]!);
        right = rect[2]!;
      }
      near(right, bounds[2]!);
    }
    for (const glyph of page.glyphs.filter(g => g.unicode.trim())) {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2;
      const covered = rectangles.some(rect => x > rect[0]! && x < rect[2]! && glyph.baselineY > rect[1]! && glyph.baselineY < rect[3]!);
      assert.equal(covered, glyph.unicode === "H", "unshaded neighboring runs stay unshaded");
    }
  }
});

for (const failure of ["cancellation", "output limit"] as const)
it(`keeps wrapped background output atomic on ${failure}`, async () => {
  await convert("shading-auto", "command", failure);
});
