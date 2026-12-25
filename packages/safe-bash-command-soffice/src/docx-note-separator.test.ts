import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfEvaluatedPath } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";
import baselines from "./fixtures/docx-note-separator/baselines.json" with {type: "json"};

function bounds(path: PdfEvaluatedPath) {
  const points = path.segments.flatMap(segment => segment.kind === "rect" ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]]
    : segment.kind === "move" || segment.kind === "line" ? [[segment.x, segment.y]] : []);
  return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
}

// Rectangles were recorded from LibreOffice WASM 24.8.8.0.0, via
// @matbee/libreoffice-converter 2.7.2. Text lines were requalified against the same native runtime,
// including automatic leading below mixed-size footnote lines.
for (const mode of ["command", "sync"] as const) for (const [name, baseline] of Object.entries(baselines))
it(`paints the default note separator: ${name} (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-separator/${name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  const lines: {text: string; size: number; y: number}[] = [];
  for (const glyph of display.glyphs) {
    const y = Math.round(glyph.baselineY * 100) / 100, last = lines.at(-1);
    if (last?.size === glyph.fontSize && last.y === y) last.text += glyph.unicode;
    else lines.push({text: glyph.unicode, size: glyph.fontSize, y});
  }
  assert.deepEqual(lines.map(({text, size}) => ({text, size})), baseline.lines.map(({text, size}) => ({text, size})), "separator preserves text and sizes");
  // The recorded PDF1 baseline rounds to tenths; retain placement within one twip.
  lines.forEach((line, index) => assert.ok(Math.abs(line.y - baseline.lines[index]!.y) <= 0.050001));
  const fills = display.paths.filter(path => path.fillColor), strokes = display.paths.filter(path => path.strokeColor);
  assert.equal(fills.length, baseline.rectangle ? 1 : 0);
  assert.equal(strokes.length, baseline.rectangle ? 1 : 0);
  if (!baseline.rectangle) return;
  const [x1, top, x2, bottom] = baseline.rectangle;
  const expected = [x1!, page.height - bottom!, x2!, page.height - top!];
  for (const path of [...fills, ...strokes]) {
    assert.deepEqual(path.fillColor ?? path.strokeColor, {r: 0, g: 0, b: 0});
    bounds(path).forEach((value, index) => assert.ok(Math.abs(value - expected[index]!) < 0.06,
      `separator coordinate ${index}: ${value}, expected ${expected[index]}`));
  }
  assert.ok(Math.abs(strokes[0]!.strokeWidth - 0.1) < 0.001);
});
