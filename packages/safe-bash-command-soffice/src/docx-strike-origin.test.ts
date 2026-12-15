import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

async function convert(body: string, margin: number, route = "command") {
  // Explicit defaults retain the unkerned layout used by the recorded controls.
  const input = createStoredZipArchive({"word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'), "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgMar w:left="${margin * 20}"/></w:sectPr></w:body></w:document>`)});
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), (route === "sync" || route === "async") ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return PdfDocument.load((route === "sync" || route === "async") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
// Recorded Matbee LibreOffice WASM 2.7.2 spans: xxxx isolates the origin;
// nnnnn and mmmmmmm distinguish integer device widths from PDF glyph advances.
for (const [family, size, lengths, single, double, thickness] of [
  ["Arial", 12, [24, 33.3, 69.9], 3.1, [3.5, 2.2], [0.6, 0.4]],
  ["Arial", 24, [48, 66.7, 139.9], 6.3, [7.1, 4.7], [1.3, 0.8]],
  ["Times New Roman", 12, [24, 30, 65.3], 3.1, [3.5, 2.2], [0.7, 0.4]],
  ["Times New Roman", 24, [48, 60, 130.6], 6.2, [7, 4.6], [1.3, 0.8]],
  ["Courier New", 12, [28.8, 36, 50.4], 2.8, [3.3, 1.8], [0.8, 0.5]],
  ["Courier New", 24, [57.6, 72, 100.8], 5.6, [6.7, 3.4], [1.7, 1.1]]
] as const) for (const route of ["command", "sync"]) for (const margin of [72, 90]) for (const [word, text] of ["xxxx", "nnnnn", "mmmmmmm"].entries())
it(`matches ${family} ${size}pt body strike origins and widths for ${text} at ${margin}pt (${route})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/>`;
  const plain = await convert(`<w:p>${run(text, properties)}</w:p>`, margin, route);
  assert.equal(plain.paths.length, 0);
  for (const [index, kind] of ["strike", "dstrike"].entries()) {
    const actual = await convert(`<w:p>${run(text, properties + `<w:${kind}/>`)}</w:p>`, margin, route);
    assert.deepEqual(actual.glyphs, plain.glyphs);
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), text);
    const offsets = index === 0 ? [single] : double;
    assert.equal(actual.paths.length, offsets.length);
    for (const [line, path] of actual.paths.entries()) {
      const [start, end] = path.segments, glyph = actual.glyphs[0]!;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.x, margin + 0.1);
      assert.equal(start.x, glyph.matrix[4]);
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(start.y - glyph.baselineY - offsets[line]!) < 1e-6);
      assert.ok(Math.abs(end.x - start.x - lengths[word]!) < 1e-6);
      assert.equal(path.strokeWidth, thickness[index]);
      assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, glyph.matrix[4], glyph.baselineY]);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
  }
});

for (const route of ["command", "sync", "async", "file"]) for (const kind of ["strike", "dstrike"])
it(`preserves body strike gaps, colors and underline origins (${kind}, ${route})`, async () => {
  const properties = `<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:${kind}/><w:u w:val="single"/>`;
  const page = await convert(`<w:p>${run("nnnnn", properties)}${run(" ", "")}${run("nnnnn", properties + '<w:color w:val="CC0000"/>')}</w:p>`, 90, route);
  const baseline = page.glyphs[0]!.baselineY;
  const strikes = page.paths.filter(path => { const start = path.segments[0]!; return "y" in start && start.y > baseline; });
  assert.equal(strikes.length, kind === "strike" ? 2 : 4);
  for (const path of strikes) {
    const start = path.segments[0]!;
    assert.ok(start.kind === "move");
    const glyph = page.glyphs.find(glyph => glyph.unicode === "n" && glyph.color.r === path.strokeColor!.r)!;
    assert.ok(Math.abs(start.x - glyph.matrix[4]) < 1e-6);
    const end = path.segments[1]!;
    assert.ok(end.kind === "line");
    assert.ok(Math.abs(end.x - start.x - 33.3) < 1e-6);
    assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, glyph.matrix[4], baseline]);
  }
  const underline = page.paths.find(path => { const start = path.segments[0]!; return "y" in start && start.y < baseline; })!;
  const start = underline.segments[0]!;
  assert.ok(start.kind === "move");
  assert.equal(start.x, 90.1, "plain gaps isolate underlines at the text paint origin");
});
