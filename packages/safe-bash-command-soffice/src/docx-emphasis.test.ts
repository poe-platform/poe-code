import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-emphasis/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Command and sync cover both renderers; wrappers retain every mark shape and raised/lowered text.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync"
  || ["dot-direct", "circle-direct", "comma-direct", "underDot-direct", "superscript-dot", "subscript-underDot"].includes(sample.name)))
it(`retains DOCX character emphasis ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-emphasis/${sample.name}.docx`, import.meta.url)));
  const {glyphs, paths} = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before HH HH AfterSecond body paragraph.");
  const marked = glyphs.filter(g => g.unicode === "H"), next = glyphs.find(g => g.unicode === "S")!;
  close(792 - marked[0]!.baselineY, sample.bodyY, "first baseline", 0.051);
  close(792 - next.baselineY, sample.nextY, "next paragraph baseline", 0.051);
  for (const [index, glyph] of marked.entries()) {
    assert.equal(glyph.fontSize, sample.size);
    close(glyph.matrix[4]!, sample.glyphX[index]!, "glyph origin and advance", 0.15);
  }
  const marks = paths.filter(p => p.fillColor?.r === 0.8 && p.fillColor.g === 0 && p.fillColor.b === 0);
  assert.equal(marks.length, sample.marks.length, "one mark per visible glyph, none over spaces or resets");
  for (const [index, mark] of marks.entries()) {
    const points = mark.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
    const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    for (let edge = 0; edge < 4; edge++) close(bounds[edge]!, sample.marks[index]![edge]!, "mark ink bounds", 0.2);
    assert.equal(mark.segments.filter(s => s.kind === "close").length, sample.name.startsWith("circle") ? 2 : 1, "circle has an open center");
  }
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps emphasis conversion atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-emphasis/dot-direct.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const) it(`keeps emphasis independent of body text outlines (${route})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/><w:color w:val="CC0000"/><w:outline/><w:em w:val="dot"/></w:rPr><w:t>HH HH</w:t></w:r></w:p></w:body></w:document>'
  )});
  const {glyphs, paths} = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "HH HH");
  for (const glyph of glyphs.filter(g => g.unicode === "H")) {
    assert.deepEqual(glyph.outline?.fillColor, {r: 1, g: 1, b: 1});
    assert.deepEqual(glyph.outline?.strokeColor, {r: 0.8, g: 0, b: 0});
  }
  assert.equal(paths.filter(p => p.fillColor?.r === 0.8 && p.fillColor.g === 0 && p.fillColor.b === 0).length, 4);
});
