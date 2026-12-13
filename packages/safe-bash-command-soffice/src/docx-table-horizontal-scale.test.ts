import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-table-horizontal-scale/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, ...streams})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  } finally { await fs.destroy(); }
}

const controls = new Map<string, ReturnType<typeof convert>>();

// Recorded LibreOffice WASM 24.8.8.0, @matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No reference tool runs in tests.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" ||
  sample.name === "character-metrics-next-table-w-150" || sample.name === "character-metrics-expanded-table-w-wrap"))
it(`DOCX table horizontal scaling matches ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-horizontal-scale/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  const controlName = "character-metrics-next-table-w-100", key = `${route}/${controlName}`;
  let control = controls.get(key);
  if (!control) {
    control = readFile(new URL(`./fixtures/docx-table-horizontal-scale/${controlName}.docx`, import.meta.url)).then(bytes => convert(new Uint8Array(bytes), route));
    controls.set(key, control);
  }
  const normalGlyphs = await control;
  const normal = normalGlyphs.find(glyph => glyph.unicode === "H")!;
  const outlinePoints = (glyph: typeof normal) => glyph.outline!.segments.flatMap(segment =>
    segment.kind === "move" || segment.kind === "line" ? [[segment.x - glyph.matrix[4], segment.y - glyph.baselineY]] : []);
  assert.ok(outlinePoints(normal).length > 0);
  const lines: typeof glyphs[] = [];
  for (const glyph of glyphs) {
    if (!lines.length || Math.abs(lines.at(-1)![0]!.baselineY - glyph.baselineY) > 0.001) lines.push([]);
    lines.at(-1)!.push(glyph);
  }
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")), sample.lines.map(line => line.text), "line breaks");
  for (const [index, line] of lines.entries()) {
    const expected = sample.lines[index]!;
    const anchor = line.findIndex(g => g.unicode === "H");
    if (anchor >= 0) for (const [i, glyph] of line.entries()) {
      // Isolate horizontal scaling from pre-existing font-width/table-origin rounding.
      assert.ok(Math.abs(glyph.matrix[4] - line[anchor]!.matrix[4] - (expected.x[i]! - expected.x[anchor]!)) < 0.2,
        `line ${index}, glyph ${i}: relative origin ${glyph.matrix[4] - line[anchor]!.matrix[4]}, expected ${expected.x[i]! - expected.x[anchor]!}`);
    }
    for (const glyph of line) {
      assert.deepEqual(glyph.matrix.slice(1, 4), [0, 0, 1], "vertical transform stays unchanged");
      const points = outlinePoints(glyph), reference = outlinePoints(normalGlyphs.find(value => value.unicode === glyph.unicode)!);
      assert.equal(points.length, reference.length);
      for (const [i, point] of points.entries()) {
        assert.ok(Math.abs(point[0]! - reference[i]![0]! * (glyph.unicode === "H" ? sample.scale : 1)) < 0.00001, "actual outline width scales only on the authored run");
        assert.ok(Math.abs(point[1]! - reference[i]![1]!) < 0.00001, "actual outline height and baseline stay unchanged");
      }
      assert.equal(glyph.fontName, "LiberationSans");
    }
    if (route !== "sync" || index < lines.length - 1) assert.ok(Math.abs(lines[0]![0]!.baselineY - line[0]!.baselineY - (expected.y - sample.lines[0]!.y)) < 0.002, `vertical geometry line ${index}: ${lines[0]![0]!.baselineY - line[0]!.baselineY}, expected ${expected.y - sample.lines[0]!.y}`);
  }
  if (route === "sync") {
    // The buffered API has a pre-existing following-body baseline offset.
    // Compare growth against its unspaced control to isolate horizontal scaling.
    const name = sample.name.includes("wrap") ? "character-metrics-expanded-table-w-wrap-control" : "character-metrics-next-table-w-100";
    const reference = measurements.find(value => value.name === name)!;
    let control = controls.get(`${route}/${name}`);
    if (!control) {
      control = readFile(new URL(`./fixtures/docx-table-horizontal-scale/${name}.docx`, import.meta.url)).then(bytes => convert(new Uint8Array(bytes), route));
      controls.set(`${route}/${name}`, control);
    }
    const zero = await control;
    assert.ok(Math.abs(zero.at(-1)!.baselineY - glyphs.at(-1)!.baselineY - (sample.lines.at(-1)!.y - reference.lines.at(-1)!.y)) < 0.002);
  }
  const h = glyphs.filter(g => g.unicode === "H");
  const reference = sample.lines.flatMap(line => [...line.text].map((c, i) => ({c, x: line.x[i]!}))).filter(g => g.c === "H");
  assert.ok(Math.abs(h[1]!.matrix[4] - h[0]!.matrix[4] - (reference[1]!.x - reference[0]!.x)) < 0.001, "first pair advance");
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps source and existing output on table scaling conversion ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-horizontal-scale/character-metrics-next-table-w-150.docx", import.meta.url)));
  const previous = new TextEncoder().encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else await assert.rejects(operation, /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
