import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-table-character-spacing/metrics.json" with {type: "json"};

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
for (const route of ["command", "file", "async", "sync"] as const) for (const sample of measurements)
it(`DOCX table character spacing matches ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-character-spacing/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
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
      // Isolate tracking from pre-existing font-width/table-origin rounding.
      assert.ok(Math.abs(glyph.matrix[4] - line[anchor]!.matrix[4] - (expected.x[i]! - expected.x[anchor]!)) < 0.2,
        `line ${index}, glyph ${i}: relative origin ${glyph.matrix[4] - line[anchor]!.matrix[4]}, expected ${expected.x[i]! - expected.x[anchor]!}`);
    }
    for (const glyph of line) {
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
      assert.equal(glyph.fontName, "LiberationSans");
    }
    if (route !== "sync" || index < lines.length - 1) assert.ok(Math.abs(lines[0]![0]!.baselineY - line[0]!.baselineY - (expected.y - sample.lines[0]!.y)) < 0.002, `vertical geometry line ${index}: ${lines[0]![0]!.baselineY - line[0]!.baselineY}, expected ${expected.y - sample.lines[0]!.y}`);
  }
  if (route === "sync") {
    // The buffered API has a pre-existing following-body baseline offset.
    // Compare growth against its unspaced control to isolate character spacing.
    const name = sample.name.includes("wrap") ? "character-metrics-expanded-table-spacing-wrap-control" : "character-metrics-next-table-spacing-0";
    const reference = measurements.find(value => value.name === name)!;
    let control = controls.get(name);
    if (!control) {
      control = readFile(new URL(`./fixtures/docx-table-character-spacing/${name}.docx`, import.meta.url)).then(bytes => convert(new Uint8Array(bytes), route));
      controls.set(name, control);
    }
    const zero = await control;
    assert.ok(Math.abs(zero.at(-1)!.baselineY - glyphs.at(-1)!.baselineY - (sample.lines.at(-1)!.y - reference.lines.at(-1)!.y)) < 0.002);
  }
  const h = glyphs.filter(g => g.unicode === "H");
  const reference = sample.lines.flatMap(line => [...line.text].map((c, i) => ({c, x: line.x[i]!}))).filter(g => g.c === "H");
  assert.ok(Math.abs(h[1]!.matrix[4] - h[0]!.matrix[4] - (reference[1]!.x - reference[0]!.x)) < 0.001, "first pair advance");
});

function table(spacing: string, split = false, inherited = false, width = 6000) {
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const format = inherited ? '<w:rStyle w:val="Child"/>' : `<w:spacing w:val="${spacing}"/>`;
  const content = (split ? run("H", format) + run("HH", format) : run("HHH", format)) + run("AA", '<w:spacing w:val="0"/>');
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${w}"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid><w:tr><w:tc><w:p>${content}</w:p></w:tc></w:tr></w:tbl><w:p>${run("Next")}</w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${w}"><w:style w:type="character" w:styleId="Parent"><w:name w:val="Parent"/><w:rPr><w:spacing w:val="${spacing}"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Parent"/></w:style></w:styles>`)
  });
}

for (const route of ["command", "sync"] as const) for (const spacing of [-200, -40, -20, 40, 200])
it(`keeps split and inherited spacing, contraction bounds and unspaced neighbors (${route}, ${spacing})`, async () => {
  const direct = await convert(table(String(spacing)), route);
  for (const [split, inherited] of [[true, false], [false, true], [true, true]]) {
    const glyphs = await convert(table(String(spacing), split, inherited), route);
    assert.equal(glyphs.length, direct.length);
    for (const [index, glyph] of glyphs.entries()) {
      const expected = direct[index]!;
      assert.equal(glyph.unicode, expected.unicode);
      assert.equal(glyph.fontName, expected.fontName);
      assert.equal(glyph.fontSize, expected.fontSize);
      assert.deepEqual(glyph.color, expected.color);
      for (const [axis, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - expected.matrix[axis]!) < 1e-9);
      for (const [axis, value] of glyph.bbox.entries()) assert.ok(Math.abs(value - expected.bbox[axis]!) < 1e-9);
    }
  }
  assert.equal(direct.map(g => g.unicode).join(""), "HHHAANext");
  const expected = spacing <= -40 ? 6.672 : spacing === -20 ? 7.668 : spacing === 40 ? 10.656 : 18.66;
  assert.ok(Math.abs(direct[1]!.matrix[4] - direct[0]!.matrix[4] - expected) < 0.001);
  const zero = await convert(table("0"), route);
  assert.ok(Math.abs((direct[4]!.matrix[4] - direct[3]!.matrix[4]) - (zero[4]!.matrix[4] - zero[3]!.matrix[4])) < 1e-9);
  assert.deepEqual(direct.slice(5).map(g => [g.unicode, g.matrix, g.fontSize, g.fontName, g.bbox]), zero.slice(5).map(g => [g.unicode, g.matrix, g.fontSize, g.fontName, g.bbox]), "following paragraph is unchanged");
});

for (const failure of ["invalid spacing", "output limit", "cancellation"] as const)
it(`table character spacing preserves source and previous output on ${failure}`, async () => {
  const input = table(failure === "invalid spacing" ? "1.5" : "40");
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    let stderr = "";
    const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "output limit" || failure === "cancellation") await assert.rejects(async () => result,
      failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      assert.equal((await result).exitCode, 1);
      assert.ok(stderr.includes("Invalid DOCX character spacing"), stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const) it(`condensed table runs restart tracking at wrapped line starts (${route})`, async () => {
  const glyphs = await convert(table("-20", false, false, 526), route);
  const letters = glyphs.slice(0, 5);
  assert.equal(new Set(letters.map(g => g.baselineY)).size, 5, "15.5pt cell fits one glyph on every line");
  assert.ok(letters.every(g => Math.abs(g.matrix[4] - letters[0]!.matrix[4]) < 0.001));
});
