import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommands, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli, readZipArchiveEntries } from "./index.js";

const routes = ["sync", "bytes", "file", "soffice", "libreoffice"] as const;
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
const document = (directions: (string | undefined)[], content = run("ABCDEF"), height: number | null = 3000) => createStoredZipArchive({
  "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'),
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl>
  <w:tblPr><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="120" w:type="dxa"/><w:bottom w:w="120" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${directions.map(() => '<w:gridCol w:w="2400"/>').join("")}</w:tblGrid>
  <w:tr><w:trPr>${height === null ? "" : `<w:trHeight w:val="${height}" w:hRule="exact"/>`}</w:trPr>${directions.map(direction => `<w:tc><w:tcPr>${direction === undefined ? "" : `<w:textDirection w:val="${direction}"/>`}</w:tcPr><w:p>${content}</w:p></w:tc>`).join("")}</w:tr>
  </w:tbl><w:p>${run("After")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`)
});
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommands().find(command => command.name === route)!.execute({command: route, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {...result, stderr: "stderr" in result ? result.stderr : stderr, output};
  } finally { await fs.destroy(); }
}

for (const route of routes.filter(route => route !== "libreoffice")) it(`rotates DOCX cell glyphs in opposite directions without affecting adjacent horizontal text (${route})`, async () => {
  const result = await convert(document(["tbRl", "btLr", "lrTb"]), route);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(result.output);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFABCDEFABCDEFAfter");
  // LibreOffice 24.2 native controls: tbRl A→F decreases Y (715.8→674.6),
  // btLr increases Y (574.2→615.4); lrTb advances X. Both rotate, not stack.
  for (const [cell, sign] of [[0, -1], [1, 1], [2, 0]]) {
    const label = glyphs.slice(cell! * 6, cell! * 6 + 6);
    for (const glyph of label) {
      const [a, b, c, d, x, y] = glyph.matrix;
      assert.ok(Math.abs(a! - (sign ? 0 : 1)) < 0.001);
      assert.ok(Math.abs(b! - sign!) < 0.001);
      assert.ok(Math.abs(c! + sign!) < 0.001);
      assert.ok(Math.abs(d! - (sign ? 0 : 1)) < 0.001);
      assert.ok(x! >= 54 + cell! * 120 && x! <= 174 + cell! * 120);
      assert.ok(y! >= 570 && y! <= 720);
    }
    for (let i = 1; i < label.length; i++) {
      const previous = label[i - 1]!.matrix, current = label[i]!.matrix;
      if (sign) {
        assert.equal(current[4], previous[4]);
        assert.ok((current[5] - previous[5]) * sign > 0);
      } else {
        assert.equal(current[5], previous[5]);
        assert.ok(current[4] > previous[4]);
      }
    }
    if (sign === -1) assert.ok(label[0]!.matrix[4] > 54 + 60, "downwards text starts on the right");
    if (sign === 1) assert.ok(label[0]!.matrix[4] < 174 + 60, "upwards text starts on the left");
  }
  assert.equal(glyphs[18]!.matrix[1], 0);
});

// LibreOffice WASM 2.7.2 imports tbRlV as TB_RL, with the same Latin
// glyph rotation, advance and placement as tbRl (not upright stacking).
for (const route of routes) it(`imports tbRlV as tbRl without changing text, font size or geometry (${route})`, async () => {
  const content = run("Ab12", '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>');
  const actual = await convert(document(["tbRlV", "lrTb"], content, 1800), route);
  const control = await convert(document(["tbRl", "lrTb"], content, 1800), route);
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(control.exitCode, 0, control.stderr);
  assert.equal(actual.stderr, "");
  const display = PdfDocument.load(actual.output).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Ab12Ab12After");
  for (const glyph of display.glyphs.slice(0, 4)) {
    assert.deepEqual(glyph.matrix.slice(0, 4), [0, -1, 1, 0]);
    assert.equal(glyph.fontSize, 12);
  }
  assert.equal(display.glyphs[4]!.matrix[1], 0);
  assert.ok(display.glyphs[3]!.matrix[5] < display.glyphs[0]!.matrix[5]);
  assert.deepEqual(display, PdfDocument.load(control.output).getPage(0).evaluateDisplayList());
});

for (const route of ["sync", "soffice"] as const)
for (const scenario of ["selected", "default", "style reset", "cell reset"] as const)
it(`resolves inherited tbRlV and horizontal resets (${route}, ${scenario})`, async () => {
  const parts = readZipArchiveEntries(document([scenario === "cell reset" ? "lrTb" : undefined, "lrTb"]));
  const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="table" w:styleId="Base"><w:tcPr><w:textDirection w:val="tbRlV"/></w:tcPr></w:style><w:style w:type="table" w:styleId="Child"${scenario === "default" ? ' w:default="1"' : ""}><w:basedOn w:val="Base"/>${scenario === "style reset" ? '<w:tcPr><w:textDirection w:val="lrTb"/></w:tcPr>' : ""}</w:style></w:styles>`;
  const xml = new TextDecoder().decode(parts.get("word/document.xml")).replace("<w:tblPr>", `<w:tblPr>${scenario === "default" ? "" : '<w:tblStyle w:val="Child"/>'}`);
  const result = await convert(createStoredZipArchive({"word/document.xml": new TextEncoder().encode(xml), "word/styles.xml": new TextEncoder().encode(styles)}), route);
  const control = await convert(document([scenario.endsWith("reset") ? "lrTb" : "tbRl", "lrTb"]), route);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(control.exitCode, 0, control.stderr);
  assert.deepEqual(PdfDocument.load(result.output).getPage(0).evaluateDisplayList(), PdfDocument.load(control.output).getPage(0).evaluateDisplayList());
});

for (const route of ["sync", "soffice"] as const) {
  it(`keeps explicit lrTb identical to the horizontal default (${route})`, async () => {
    const explicit = await convert(document(["lrTb"]), route), implicit = await convert(document([undefined]), route);
    assert.equal(explicit.exitCode, 0); assert.equal(implicit.exitCode, 0);
    assert.deepEqual(explicit.output, implicit.output);
  });
  for (const direction of ["tbRl", "btLr", "tbRlV"]) {
    it(`preserves rotated glyph appearance, emphasis and cell clipping (${direction}, ${route})`, async () => {
      const result = await convert(document([direction], run("ABC", "<w:b/>") + run("DEF", "<w:i/>")), route);
      assert.equal(result.exitCode, 0, result.stderr);
      const page = PdfDocument.load(result.output).getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.deepEqual(glyphs.slice(0, 6).map(g => g.fontName), ["Helvetica-Bold", "Helvetica-Bold", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-Oblique", "Helvetica-Oblique"]);
      const control = PdfDocument.create(), reference = control.addPage();
      for (const glyph of glyphs.slice(0, 6)) reference.drawText(glyph.unicode!, {x: glyph.matrix[4], y: glyph.matrix[5], size: 10, font: glyph.fontName as "Helvetica-Bold" | "Helvetica-Oblique", rotateRadians: direction === "btLr" ? Math.PI / 2 : -Math.PI / 2});
      const actual = decodePngImage(page.renderToPng({scale: 1})), expected = decodePngImage(reference.renderToPng({scale: 1}));
      for (let y = 74; y < 220; y++) for (let x = 56; x < 172; x++) {
        const offset = (y * actual.width + x) * 4;
        assert.deepEqual(actual.data.subarray(offset, offset + 4), expected.data.subarray(offset, offset + 4));
      }
      const overflow = await convert(document([direction], run("ABCDEFGHIJKLMN".repeat(8)), 400), route);
      const empty = await convert(document([direction], run(""), 400), route);
      assert.equal(overflow.exitCode, 0); assert.equal(empty.exitCode, 0);
      const a = decodePngImage(PdfDocument.load(overflow.output).getPage(0).renderToPng({scale: 1}));
      const b = decodePngImage(PdfDocument.load(empty.output).getPage(0).renderToPng({scale: 1}));
      for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
        if (x >= 54 && x <= 174 && y >= 72 && y <= 92) continue;
        const offset = (y * a.width + x) * 4;
        assert.deepEqual(a.data.subarray(offset, offset + 4), b.data.subarray(offset, offset + 4), "no ink outside cell");
      }
    });
  }
}

for (const failure of ["input limit", "output limit", "cancellation", "cancel publication"] as const) it(`keeps vertical conversion atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(["tbRlV", "btLr"]), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommands(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : failure === "input limit" ? {limits: {maxInputBytes: 1}} : {})[0]!;
    await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs: failure === "cancel publication" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : failure === "input limit" ? {message: "Input byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["sync", "soffice"] as const) for (const direction of ["tbRl", "btLr"]) it(`grows automatic rows to fit vertical text (${direction}, ${route})`, async () => {
  const result = await convert(document([direction], run("ABCDEF"), null), route);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
  // This table has no authored border; measure the vertical label itself.
  const positions = display.glyphs.slice(0, 6).map(glyph => glyph.matrix[5]);
  assert.ok(Math.max(...positions) - Math.min(...positions) > 30);
  assert.ok(display.glyphs[6]!.matrix[5] < Math.min(...positions));
});

for (const route of ["sync", "soffice"] as const) it(`retains cell directions in repeated headers after a page break (${route})`, async () => {
  const parts = readZipArchiveEntries(document(["tbRl", "btLr"], run("ABCDEF"), 1500));
  let xml = new TextDecoder().decode(parts.get("word/document.xml"));
  const first = xml.indexOf("<w:tr>"), end = xml.indexOf("</w:tr>") + "</w:tr>".length;
  const row = xml.slice(first, end), header = row.replace("<w:trPr>", "<w:trPr><w:tblHeader/>");
  xml = xml.slice(0, first) + header + row.replace('w:val="1500"', 'w:val="6000"').repeat(2) + xml.slice(end);
  const result = await convert(createStoredZipArchive({...Object.fromEntries(parts), "word/document.xml": new TextEncoder().encode(xml)}), route);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(result.output);
  assert.equal(pdf.pageCount, 2);
  const headers = [0, 1].map(page => pdf.getPage(page).evaluateDisplayList().glyphs.slice(0, 12));
  assert.deepEqual(headers[0]!.map(g => g.matrix), headers[1]!.map(g => g.matrix));
  assert.equal(headers[1]![0]!.matrix[1], -1);
  assert.equal(headers[1]![6]!.matrix[1], 1);
});
