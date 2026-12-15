import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";


import measurements from "./fixtures/docx-note-width/metrics.json" with {type: "json"};
import trackingMeasurements from "./fixtures/docx-note-width/tracking.json" with {type: "json"};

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
// Glyph outline bounds and relative origins recorded from LibreOffice WASM 24.8.8
// (@matbee/libreoffice-converter 2.7.2, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1).
for (const route of ["command", "async", "sync"] as const)
for (const {name, glyphs: expected} of [...measurements, ...trackingMeasurements]) {
  it(`${name} (${route})`, async () => {
    const fixture = (extension: string) => new URL(`./fixtures/docx-note-width/${name}.${extension}`, import.meta.url);
    const {glyphs} = await convert(new Uint8Array(await readFile(fixture("docx"))), route);
    const actual = glyphs.filter(g => g.unicode === "H");
    assert.equal(actual.length, expected.length);
    for (const [i, glyph] of actual.entries()) {
      const target = expected[i]!;
      const bounds = (g: typeof glyph) => {
        const points = g.outline!.segments.filter(p => "x" in p);
        const xs = points.map(p => (p as {x: number}).x), ys = points.map(p => (p as {y: number}).y);
        return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
      };
      const actualBounds = bounds(glyph);
      assert.ok(Math.abs(actualBounds[0]! - target.width) < 0.01, "glyph outline width");
      assert.ok(Math.abs(actualBounds[1]! - target.height) < 0.01, "glyph outline height");
      assert.ok(Math.abs(glyph.matrix[4] - actual[0]!.matrix[4] - target.x) < 0.3, `horizontal origin ${i}`);
      assert.ok(Math.abs(glyph.baselineY - actual[0]!.baselineY - target.y) < 0.15, `baseline ${i}`);
    }
  });
}

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", scale: string, spacing = 0, decoration = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/><w:t>AA</w:t></w:r>${`<w:r><w:rPr><w:w w:val="${scale}"/><w:spacing w:val="${spacing}"/>${decoration}</w:rPr><w:t>H</w:t></w:r>`.repeat(2)}<w:r><w:t>ZZ</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const kind of ["footnote", "endnote"] as const)
for (const scale of [50, 150])
it(`${kind} width preserves labels, neighboring runs and baselines (${scale})`, async () => {
  const {glyphs: control} = await convert(note(kind, "100"), "command"), {glyphs: scaled} = await convert(note(kind, String(scale)), "command");
  assert.equal(scaled.map(g => g.unicode).join(""), control.map(g => g.unicode).join(""));
  const start = scaled.findIndex(g => g.unicode === "H");
  for (const [index, glyph] of scaled.entries()) {
    const original = control[index]!;
    assert.equal(glyph.baselineY, original.baselineY);
    assert.ok(Math.abs(glyph.bbox[3] - glyph.bbox[1] - original.bbox[3] + original.bbox[1]) < 0.001, "vertical size");
    const factor = glyph.unicode === "H" ? scale / 100 : 1;
    assert.ok(Math.abs(glyph.advanceWidth - original.advanceWidth * factor) < 0.001);
    // The unscaled HH control rounds its 17.328pt layout to 17.35pt.
    const shift = Math.max(0, Math.min(2, index - start)) * 8.664 * (scale / 100 - 1) - (index > start + 1 ? 0.022 : 0);
    assert.ok(Math.abs(glyph.matrix[4] - original.matrix[4] - shift) < 0.001);
  }
});
for (const route of ["command", "sync"] as const)
for (const scale of [50, 150])
for (const spacing of [-20, 40])
it(`footnote width keeps tracking, neighboring text and decoration extents (${route}, ${scale}, ${spacing})`, async () => {
  const {glyphs: control} = await convert(note("footnote", String(scale)), route);
  const {glyphs, paths} = await convert(note("footnote", String(scale), spacing,
    '<w:highlight w:val="yellow"/><w:u w:val="single"/><w:strike/>'), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), control.map(g => g.unicode).join(""));
  const start = glyphs.findIndex(g => g.unicode === "H");
  for (const [index, glyph] of glyphs.entries()) {
    const original = control[index]!;
    assert.equal(glyph.fontSize, original.fontSize);
    assert.equal(glyph.baselineY, original.baselineY);
    assert.deepEqual(glyph.matrix.slice(0, 4), original.matrix.slice(0, 4));
    const shift = index <= start ? 0 : spacing < 0 ? -0.996 : index === start + 1 ? 1.992 : 3.984;
    assert.ok(Math.abs(glyph.matrix[4] - original.matrix[4] - shift) < 0.001, `neighbor origin ${index}`);
  }
  const first = glyphs[start]!, following = glyphs[start + 2]!;
  const backgrounds = paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 1 && path.fillColor.b === 0);
  assert.equal(backgrounds.length, 1);
  const background = backgrounds[0]!.segments[0]!;
  assert.equal(background.kind, "rect");
  if (background.kind === "rect") {
    assert.ok(Math.abs(background.x + 0.1 - first.matrix[4]) < 0.001);
    assert.ok(Math.abs(background.x + background.width + 0.1 - following.matrix[4]) < 0.001, "highlight extent");
    assert.ok(Math.abs(background.height - 13.75) < 0.001, "highlight height");
  }
  const strokes = paths.filter(path => path.segments.length === 2 && path.segments[0]?.kind === "move" && path.segments[1]?.kind === "line");
  assert.equal(strokes.length, 2);
  for (const stroke of strokes) {
    const left = stroke.segments[0]!, right = stroke.segments[1]!;
    assert.ok(left.kind === "move" && right.kind === "line");
    assert.ok(Math.abs(left.x + 0.1 - first.matrix[4]) < 0.001);
    // Recorded straight-underline controls include terminal negative tracking;
    // strike and highlight keep the full run extent.
    const terminal = left.y < first.baselineY && spacing < 0 ? -0.996 : 0;
    assert.ok(Math.abs(right.x + 0.1 - following.matrix[4] - terminal) < 0.001, "underline/strike extent");
  }
});
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["output limit", "cancellation"] as const)
it(`${kind} scaling preserves source and previous output on ${failure}`, async () => {
  const input = note(kind, "150", 40);
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(async () => result,
      failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
