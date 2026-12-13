import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

import { DocxStoryLines, docxStoryLayout } from "./docx-stories.js";
import { docxRunBorder, docxStoryBorderLines } from "./docx-run-border.js";
import { docxRunWidth } from "./docx-run-size.js";
import references from "./fixtures/docx-footnote-border-wrap/wasm.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024});
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No reference runtime in tests.
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references)
it(`retains fitting footnote border separators: ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-footnote-border-wrap/${reference.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  const glyphs = page.glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), reference.glyphs.map(g => g.text).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const expected = reference.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.15, `glyph ${index} x`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.y) < 0.1, `glyph ${index} baseline`);
  }
  const paths = page.paths.filter(p => p.strokeColor?.b === 1 && p.strokeColor.r === 0 && p.strokeColor.g === 0);
  assert.equal(paths.length, reference.paths.length);
  for (const [index, path] of paths.entries()) {
    const expected = reference.paths[index]!;
    const points = path.segments.flatMap(s => "x" in s ? [[s.x, 792 - s.y]] : []);
    const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    bounds.forEach((value, axis) => assert.ok(Math.abs(value - expected.rect[axis]!) < 0.1, `border ${index} axis ${axis}: ${value} vs ${expected.rect[axis]}`));
    assert.equal(path.strokeWidth, expected.width);
    assert.deepEqual(path.dashArray ?? [], reference.name.includes("dotted") ? [0.5, 1] : []);
  }
});

for (const padding of [0, 3])
for (const fits of [false, true])
for (const transition of [false, true])
it(`fits wrap border space including padding ${padding}, fitting ${fits}, style transition ${transition}`, () => {
  const border = docxRunBorder("single", "4", "0000FF", String(padding))!;
  const style = {border, size: 12, fontFamily: "Helvetica" as const};
  const word = docxRunWidth("HH", 12, false, false, "Helvetica"), space = docxRunWidth(" ", 12, false, false, "Helvetica");
  const width = 2 * (border.width + border.space) + word + (fits ? space + 0.1 : space - 0.1);
  const layout = new DocxStoryLines(width, 700);
  if (transition) { layout.add("HH ", style); layout.add("HH", {...style, bold: true}); }
  else layout.add("HH HH", style);
  layout.endLine();
  assert.equal(layout.lines.length, 2);
  const before = structuredClone(layout.lines);
  const edges = [...docxStoryBorderLines(layout.lines[0]!, 0, 600)];
  const right = Math.max(...edges.flatMap(e => [e.x1, e.x2]));
  assert.ok(Math.abs(right - (2 * (border.width + border.space) + word + (fits ? space : 0) - 0.05)) < 0.001);
  assert.deepEqual(layout.lines, before, "painting preserves glyph layout");
});

for (const kind of ["header", "footer"] as const)
it(`retains fitting wrapped separators in ${kind}`, () => {
  const border = docxRunBorder("dotted", "4", "0000FF", "3")!;
  const parts = [{text: "HH HH\n", size: 12, fontFamily: "Helvetica" as const, border}];
  const story = docxStoryLayout(208, 792, {header: kind === "header" ? parts : [], footer: kind === "footer" ? parts : [],
    margins: {left: 90, right: 90, top: 72, bottom: 72, header: 36, footer: 36}});
  const lines = story[kind];
  assert.equal(lines.length, 2);
  const edges = [...docxStoryBorderLines(lines[0]!, 0, 600)];
  assert.ok(Math.abs(Math.max(...edges.flatMap(e => [e.x1, e.x2])) - 27.614) < 0.001);
});
