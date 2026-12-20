import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";

async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(route === "sync" ? [...files.keys()].sort()
      : (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)).sort(), ["/input.docx", "/input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0);
  } finally {await fs.destroy();}
}

// Actual @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Recorded blank-tab interiors
// at 144/288/576 DPI distinguish the endnote's local (681.85, -2.6) from
// absolute 679.25. Footnote/off interiors already match. No live oracle in tests.
// X endpoints below preserve current output; reference horizontal extents and
// note labels are separate residuals, not part of this vertical-origin check.
for (const route of ["command", "sync"] as const)
for (const [kind, baseline] of [["footnote", 74.75], ["endnote", 681.85]] as const)
it(`preserves the recorded ${kind} local tab stroke and off control (${route})`, async () => {
  const pages = [];
  for (const state of ["on", "off"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-tab-origin/${kind}-isolated-${state}.docx`, import.meta.url)));
    pages.push(await convert(input, route));
  }
  const [on, off] = pages.map(page => page.evaluateDisplayList());
  assert.deepEqual(on!.glyphs, off!.glyphs, "all glyph traces, labels, styles and tab advances stay fixed");
  assert.ok(Math.abs(on!.glyphs[18]!.matrix[4] - 178.45) < 0.0001);
  const strokes = on!.paths.filter(path => path.strokeColor?.b === 1);
  assert.equal(strokes.length, 1);
  assert.deepEqual(on!.paths.filter(path => path.strokeColor?.b !== 1), off!.paths, "separator and other paint stay fixed");
  assert.equal(strokes[0]!.strokeWidth, 1.3);
  assert.deepEqual(strokes[0]!.strokeColor, {r: 0, g: 0, b: 1});
  const left = kind === "footnote" ? 158.4 : route === "command" ? 155.31334375 : 155.3;
  const right = kind === "endnote" && route === "command" ? 178.35 : 178.4;
  const [start, end] = strokes[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - left) < 0.00001 && Math.abs(end.x - right) < 0.00001);
  assert.ok(Math.abs(start.y - (baseline - 2.6)) < 0.00001 && start.y === end.y);
  // The matrix survives PDF serialization/evaluation, including form XObjects.
  // An absolute stroke at the same evaluated Y must fail this assertion.
  assert.ok(strokes[0]!.strokeMatrix);
  assert.deepEqual(strokes[0]!.strokeMatrix.map(value => Math.round(value * 1e8) / 1e8), [1, 0, 0, 1, 0, baseline]);
  assert.equal(Math.round((start.y - strokes[0]!.strokeMatrix[5]) * 1e8) / 1e8, -2.6);
});

it("keeps the unshaped synchronous endnote tab at its local text origin", async () => {
  const pages = [];
  for (const state of ["on", "off"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-tab-origin/endnote-isolated-${state}.docx`, import.meta.url)));
    const parts = readZipArchiveEntries(input);
    // Turn off pair shaping to exercise the buffered direct tab painter.
    parts.set("word/styles.xml", new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'));
    pages.push(await convert(createStoredZipArchive(Object.fromEntries(parts)), "sync"));
  }
  assert.ok(pages[0]!.getContentAst().every(node => node.kind !== "xobject"), "no shaped forms");
  const [on, off] = pages.map(page => page.evaluateDisplayList());
  assert.deepEqual(on!.glyphs, off!.glyphs);
  const strokes = on!.paths.filter(path => path.strokeColor?.b === 1);
  assert.equal(strokes.length, 1);
  const stroke = strokes[0]!, baseline = on!.glyphs[12]!.baselineY;
  assert.deepEqual(stroke.strokeMatrix, [1, 0, 0, 1, 0, baseline]);
  assert.equal(stroke.strokeWidth, 1.3);
  assert.deepEqual(stroke.strokeColor, {r: 0, g: 0, b: 1});
  const [start, end] = stroke.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.y - baseline + 2.6) < 0.00001 && start.y === end.y);
  assert.deepEqual(on!.paths.filter(path => path !== stroke), off!.paths);
});
