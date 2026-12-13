import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { renderDocxStory } from "./docx-stories.js";
import measurements from "./fixtures/docx-story-emphasis/metrics.json" with {type: "json"};
import scriptMeasurements from "./fixtures/docx-story-emphasis-script/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  let largestRead = 0;
  const filesystem = {...fs,
    async read(...args: Parameters<typeof fs.read>) {largestRead = Math.max(largestRead, args[3]); return fs.read(...args); }
  };
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs: filesystem, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    if (route === "command" || route === "file") {
      assert.ok(largestRead > 0 && largestRead <= 16384, `bounded source reads: ${largestRead}`);
    }
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Supplied DOCX inputs omit only the unused stylesWithEffects part.
// Command and sync cover both renderers; wrappers retain every mark shape in each story.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" || [
  "header-direct", "header-circle", "header-comma", "header-under",
  "footer-direct", "footer-circle", "footer-comma", "footer-under"
].includes(sample.name)))
it(`retains DOCX story emphasis ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-emphasis/${sample.name}.docx`, import.meta.url)));
  const {glyphs, paths} = await convert(input, route);
  const marked = glyphs.filter(g => g.unicode === "H");
  assert.equal(marked.length, 4);
  assert.equal(glyphs.filter(g => g.baselineY === marked[0]!.baselineY).map(g => g.unicode).join(""), "Before HH HH After");
  close(marked[0]!.baselineY, sample.baseline, "story baseline", 0.051);
  close(glyphs.find(g => g.unicode === "X")!.baselineY, sample.bodyY, "body clearance", 0.051);
  close(glyphs.find(g => g.unicode === "S")!.baselineY, sample.nextY, "following body paragraph", 0.051);
  for (const [index, glyph] of marked.entries()) {
    assert.equal(glyph.fontSize, sample.size);
    close(glyph.matrix[4]!, sample.glyphX[index]!, "glyph origin and advance", 0.15);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
  assert.equal(paths.length, sample.marks.length, "one mark per visible glyph, none over spaces or resets");
  for (const [index, mark] of paths.entries()) {
    assert.deepEqual(mark.fillColor, marked[index]!.color);
    const points = mark.segments.flatMap(segment => "x" in segment ? [[segment.x, segment.y]] : []);
    const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    for (let edge = 0; edge < 4; edge++) close(bounds[edge]!, sample.marks[index]![edge]!, "mark ink bounds", 0.2);
    assert.equal(mark.segments.filter(s => s.kind === "close").length, sample.name.endsWith("circle") ? 2 : 1, "circle has an open center");
  }
});

// Paired automatic-script controls from the same recorded WASM build.
// Wrappers retain raised and lowered text with upper and lower marks in each story.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of scriptMeasurements.filter(sample => route === "command" || route === "sync"
  || sample.name.endsWith("-superscript-dot") || sample.name.endsWith("-subscript-underDot")))
it(`retains DOCX story script emphasis ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-emphasis-script/${sample.name}.docx`, import.meta.url)));
  const {glyphs, paths} = await convert(input, route);
  const marked = glyphs.filter(g => g.unicode === "H");
  assert.equal(marked.length, 4);
  const story = glyphs.filter(g => sample.name.startsWith("header") ? g.baselineY > 720 : g.baselineY < 100);
  assert.equal(story.map(g => g.unicode).join(""), "Before HH HH After");
  for (const glyph of story.filter(g => g.fontSize !== sample.size)) {
    assert.equal(glyph.fontSize, 12, "neighboring text keeps its font size");
    close(glyph.baselineY, sample.storyY, "neighboring story baseline", 0.051);
  }
  close(glyphs.find(g => g.unicode === "X")!.baselineY, sample.bodyY, "body clearance", 0.051);
  close(glyphs.find(g => g.unicode === "S")!.baselineY, sample.nextY, "following body paragraph", 0.051);
  for (const [index, glyph] of marked.entries()) {
    assert.equal(glyph.fontSize, sample.size, "emphasis does not change script size");
    close(glyph.baselineY, sample.baseline, "script baseline including emphasis", 0.051);
    close(glyph.matrix[4]!, sample.glyphX[index]!, "glyph origin and advance", 0.15);
  }
  assert.equal(paths.length, sample.marks.length, "spaces and neighboring runs remain unmarked");
  for (const [index, mark] of paths.entries()) {
    assert.deepEqual(mark.fillColor, marked[index]!.color);
    const points = mark.segments.flatMap(segment => "x" in segment ? [[segment.x, segment.y]] : []);
    const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    for (let edge = 0; edge < 4; edge++) close(bounds[edge]!, sample.marks[index]![edge]!, "script mark ink bounds", 0.2);
  }
});

for (const failure of ["output limit", "cancellation", "mid-conversion cancellation"] as const) it(`keeps story emphasis conversion atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-emphasis/header-direct.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const filesystem = {...fs, async read(...args: Parameters<typeof fs.read>) {
      const bytes = await fs.read(...args);
      if (failure === "mid-conversion cancellation") controller.abort();
      return bytes;
    }};
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
      ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  } finally { await fs.destroy(); }
});


for (const route of ["command", "sync"] as const) for (const kind of ["header", "footer"] as const)
it(`keeps colored emphasis, outlines and same-style resets separate in ${kind} (${route})`, async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const run = (text: string, mark: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/><w:color w:val="CC0000"/><w:outline/><w:em w:val="${mark}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${ns}" xmlns:r="${rels}"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${rels}/${kind}" Target="story.xml"/></Relationships>`,
    "word/story.xml": `<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${ns}"><w:p>${run("HH HH", "dot")}${run(" Reset ", "none")}${run("HH", "underDot")}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
  const {glyphs, paths} = await convert(input, route);
  const marked = glyphs.filter(g => g.unicode === "H");
  assert.equal(marked.length, 6);
  assert.equal(paths.length, 6, "reset and spacing glyphs stay unmarked across run boundaries");
  for (const [index, mark] of paths.entries()) {
    assert.deepEqual(mark.fillColor, {r: 0.8, g: 0, b: 0});
    assert.deepEqual(marked[index]!.outline?.fillColor, {r: 1, g: 1, b: 1});
    assert.deepEqual(marked[index]!.outline?.strokeColor, mark.fillColor);
    const point = mark.segments.find(segment => "y" in segment)!;
    assert.ok("y" in point && (index < 4 ? point.y > marked[index]!.baselineY : point.y < marked[index]!.baselineY));
  }
});

for (const emphasis of [1, 4]) for (const table of [false, true])
it(`reserves emphasis clearance between story lines and rows (${emphasis}, table=${table})`, () => {
  const content = (mark: number) => [{text: "HH HH\n", size: 24, emphasis: mark}, {text: "Next\n", size: 24}];
  const parts = (mark: number) => table ? [{row: [{width: 200, parts: content(mark)}]}] : content(mark);
  const plain = renderDocxStory(parts(0), 200, 200, 1, 1, "decimal", true);
  const marked = renderDocxStory(parts(emphasis), 200, 200, 1, 1, "decimal", true);
  assert.equal(marked.length, 2);
  close(marked[0]!.height - plain[0]!.height, 6.7, "first line reserves mark extent", 0.051);
  close(marked[0]!.ascent! - plain[0]!.ascent!, emphasis === 1 ? 6.7 : 0, "only upper marks increase ascent", 0.051);
  assert.deepEqual(marked[1], plain[1], "following line keeps its own font bounds");
  const height = plain.reduce((sum, line) => sum + line.height, 0);
  assert.throws(() => renderDocxStory(parts(emphasis), 200, height, 1, 1, "decimal", true), /does not fit/);
});
