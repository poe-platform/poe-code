import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { renderDocxStory } from "./docx-stories.js";
import measurements from "./fixtures/docx-story-line-pitch/metrics.json" with {type: "json"};

// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2 (wrapper b72a3d5,
// self-reported core d1c9e0e4). Inputs retain document, story, styles and theme;
// unused package metadata is omitted. No reference executable runs in tests.
const near = (actual: number, expected: number, tolerance = 0.051) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
type Route = "command" | "file" | "sync" | "async";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

// Command and sync cover both renderers; file and async retain both stories at every line count.
for (const route of ["command", "file", "sync", "async"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" || sample.font === "LiberationSans" && sample.size === 12))
it(`matches DOCX font pitch and anchors: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-line-pitch/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route), story = glyphs.filter(g => g.unicode === "H");
  assert.equal(story.length, sample.baselines.length * 4);
  story.forEach(g => { assert.equal(g.fontName, sample.font); assert.equal(g.fontSize, sample.size); });
  const baselines = [...new Set(story.map(g => 792 - g.baselineY))].sort((a, b) => a - b);
  assert.equal(baselines.length, sample.baselines.length);
  baselines.forEach((y, index) => {
    near(y, sample.baselines[index]!);
    if (index) near(y - baselines[index - 1]!, sample.baselines[index]! - sample.baselines[index - 1]!, 0.002);
  });
  const storyBaselines = new Set(story.map(g => g.baselineY));
  assert.equal(glyphs.filter(g => storyBaselines.has(g.baselineY)).map(g => g.unicode).join(""), "HH HH".repeat(sample.baselines.length));
  const body = glyphs.filter(g => !storyBaselines.has(g.baselineY));
  assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  if (sample.story === "header") assert.ok(body[0]!.baselineY < story.at(-1)!.baselineY - 12, "body reserves the full header");
  else { near(792 - body[0]!.baselineY, 83.25); near(792 - body.at(-1)!.baselineY, 109.1); }
});

for (const route of ["command", "file", "sync", "async"] as const) for (const kind of ["header", "footer"])
for (const [rule, line, pitch] of [["auto", 240, 27.6], ["auto", 480, 55.2], ["exact", 360, 18], ["atLeast", 360, 27.6], ["atLeast", 800, 40]] as const)
it(`uses authored ${kind} ${rule} ${line} line spacing (${route})`, async () => {
  const sample = measurements.find(sample => sample.story === kind && sample.size === 24 && sample.font === "LiberationSans" && sample.baselines.length === 3)!;
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL(`./fixtures/docx-story-line-pitch/${sample.name}.docx`, import.meta.url))));
  const storyName = `word/${kind}-script.xml`;
  entries.set(storyName, new TextEncoder().encode(`<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="${rule}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="48"/></w:rPr><w:t>HH</w:t><w:br/><w:t>HH</w:t><w:br/><w:t>HH</w:t></w:r></w:p></w:${kind === "header" ? "hdr" : "ftr"}>`));
  const glyphs = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  const baselines = [...new Set(glyphs.filter(g => g.unicode === "H").map(g => 792 - g.baselineY))].sort((a, b) => a - b);
  assert.equal(baselines.length, 3);
  near(baselines[1]! - baselines[0]!, pitch, 0.002);
  near(baselines[2]! - baselines[1]!, pitch, 0.002);
  const story = glyphs.filter(g => g.unicode === "H");
  assert.ok(story.every(g => g.fontName === "LiberationSans" && g.fontSize === 24));
  if (kind === "header" && rule === "auto") near(baselines[0]!, sample.baselines[0]!);
  // Recorded WASM exact-18pt anchors: pitch alone misses a displaced footer
  // and an oversized header reservation when the 24pt font exceeds its box.
  if (rule === "exact") {
    const expected = kind === "header" ? [50.4, 68.4, 86.4] : [716.4, 734.4, 752.4];
    baselines.forEach((y, index) => near(y, expected[index]!));
    near(792 - glyphs.find(g => g.unicode === "B")!.baselineY, kind === "header" ? 101.25 : 83.25);
    near(792 - glyphs.find(g => g.unicode === "S")!.baselineY, kind === "header" ? 127.1 : 109.1);
  }
});

it("bounds DOCX stories using resolved proportional line heights", () => {
  assert.throws(() => renderDocxStory([
    {alignment: "left", lineSpacing: {line: 480, rule: "auto"}},
    {text: "FIRST\nSECOND\nTHIRD\n", size: 24, fontFamily: "Helvetica"}
  ], 432, 100, 1, 1, "decimal", true), /does not fit/);
});
