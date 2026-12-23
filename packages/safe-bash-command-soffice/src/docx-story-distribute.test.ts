import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {DocxStoryLines} from "./docx-stories.js";
import samples from "./fixtures/docx-story-distribute/wasm.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Both target lines reach the
// paragraph edge; the direct left Reset and body retain their natural widths.
for (const route of ["sync", "command"] as const)
for (const sample of samples)
it(`distributes final ${sample.story} lines in ${sample.font}, inherited=${sample.inherited} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-distribute/${sample.file}`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))].sort((a, b) => b - a);
    assert.equal(baselines.length, sample.lines.length);
    const expectedLines = [...sample.lines].sort((a, b) => a.y - b.y);
    for (const [index, y] of baselines.entries()) {
      const line = glyphs.filter(glyph => glyph.baselineY === y), expected = expectedLines[index]!;
      assert.equal(line.map(glyph => glyph.unicode).join(""), expected.text.split(" ").join(""));
      assert.ok(Math.abs(page.height - y - expected.y) < 0.001, `line ${index}: baseline`);
      assert.ok(Math.abs(line[0]!.matrix[4] - expected.x) < 0.001, `line ${index}: left`);
      const last = line.at(-1)!;
      // Proportional-font rounding has independent sub-point residuals.
      assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - expected.right) < 0.2,
        `line ${index}: right=${last.matrix[4] + last.advanceWidth}, expected ${expected.right}`);
      for (const [column, glyph] of line.entries()) {
        assert.ok(Math.abs(glyph.matrix[4] - expected.glyphX[column]!) < 0.2, `line ${index}, glyph ${column}: origin`);
        assert.equal(glyph.fontName, expected.font);
        assert.equal(glyph.fontSize, 12);
        assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(value => Math.round(value * 255)),
          [expected.color >> 16 & 255, expected.color >> 8 & 255, expected.color & 255]);
      }
    }
    if (route === "command") assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});

it("keeps ordinary justification's final line short", () => {
  const lines = new DocxStoryLines(192, 792);
  lines.alignment = "both";
  lines.add("Alpha beta gamma delta epsilon zeta eta theta.", {fontFamily: "Courier", size: 12});
  lines.endLine();
  assert.equal(lines.lines.length, 2);
  const first = lines.lines[0]!.runs.at(-1)!, last = lines.lines[1]!.runs.at(-1)!;
  assert.ok(first.x > 100, "wrapped line expands");
  assert.equal(last.x, 0, "final line stays in one unstretched run");
});

for (const story of ["header", "footer"] as const)
for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`keeps distributed ${story} output atomic on ${failure}`, async () => {
  const sample = samples.find(sample => sample.story === story && sample.inherited)!;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-distribute/${sample.file}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("Previous PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
      error => error instanceof Error && (failure === "cancel publication" ? error.name === "AbortError" : error.message.includes("limit")));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("keeps distributed single words and tabbed lines at their natural positions", () => {
  for (const text of ["Word", "One\ttwo"]) {
    const render = (alignment: "left" | "distribute") => {
      const lines = new DocxStoryLines(192, 792);
      lines.alignment = alignment;
      lines.add(text, {fontFamily: "Courier", size: 12});
      lines.endLine();
      return lines.lines;
    };
    assert.deepEqual(render("distribute"), render("left"));
  }
});

for (const story of ["header", "footer"] as const)
for (const route of ["sync", "command"] as const)
it(`honors a multiword direct left reset over inherited ${story} distribution (${route})`, async () => {
  const sample = samples.find(sample => sample.story === story && sample.inherited && sample.font === "Courier New")!;
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL(`./fixtures/docx-story-distribute/${sample.file}`, import.meta.url))));
  const path = `word/${story}1.xml`, xml = new TextDecoder().decode(entries.get(path)!);
  assert.ok(xml.includes(">Reset</w:t>"));
  entries.set(path, new TextEncoder().encode(xml.replace(">Reset</w:t>", ">Reset here</w:t>")));
  const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/input.docx", input]]);
  const fs = createMemoryFuseFileSystem(), args = ["--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const reset = glyphs.find(glyph => glyph.unicode === "R")!;
    const line = glyphs.filter(glyph => glyph.baselineY === reset.baselineY);
    assert.equal(line.map(glyph => glyph.unicode).join(""), "Reset here");
    assert.equal(line[0]!.matrix[4], 54.1);
    assert.ok(line.at(-1)!.matrix[4] < 125, "explicit left reset must not distribute its space");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});
