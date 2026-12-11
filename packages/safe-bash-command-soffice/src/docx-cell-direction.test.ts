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
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl>
  <w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${directions.map(() => '<w:gridCol w:w="2400"/>').join("")}</w:tblGrid>
  <w:tr><w:trPr>${height === null ? "" : `<w:trHeight w:val="${height}" w:hRule="exact"/>`}</w:trPr>${directions.map(direction => `<w:tc><w:tcPr>${direction === undefined ? "" : `<w:textDirection w:val="${direction}"/>`}</w:tcPr><w:p>${content}</w:p></w:tc>`).join("")}</w:tr>
  </w:tbl><w:p>${run("After")}</w:p></w:body></w:document>`)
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

for (const route of routes) it(`rotates DOCX cell glyphs in opposite directions without affecting adjacent horizontal text (${route})`, async () => {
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

for (const route of ["sync", "soffice"] as const) {
  it(`keeps explicit lrTb identical to the horizontal default (${route})`, async () => {
    const explicit = await convert(document(["lrTb"]), route), implicit = await convert(document([undefined]), route);
    assert.equal(explicit.exitCode, 0); assert.equal(implicit.exitCode, 0);
    assert.deepEqual(explicit.output, implicit.output);
  });
  for (const direction of ["tbRl", "btLr"]) {
    it(`preserves rotated glyph appearance, emphasis and cell clipping (${direction}, ${route})`, async () => {
      const result = await convert(document([direction], run("ABC", "<w:b/>") + run("DEF", "<w:i/>")), route);
      assert.equal(result.exitCode, 0, result.stderr);
      const page = PdfDocument.load(result.output).getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.deepEqual(glyphs.slice(0, 6).map(g => g.fontName), ["Helvetica-Bold", "Helvetica-Bold", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-Oblique", "Helvetica-Oblique"]);
      const control = PdfDocument.create(), reference = control.addPage();
      reference.drawRect({x: 54, y: 570, width: 120, height: 150, fill: {r: 0.92, g: 0.94, b: 0.97}});
      for (const glyph of glyphs.slice(0, 6)) reference.drawText(glyph.unicode!, {x: glyph.matrix[4], y: glyph.matrix[5], size: 10, font: glyph.fontName as "Helvetica-Bold" | "Helvetica-Oblique", rotateRadians: direction === "tbRl" ? -Math.PI / 2 : Math.PI / 2});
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

for (const failure of ["output limit", "cancellation"] as const) it(`keeps vertical conversion atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(["tbRl", "btLr"]), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommands(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {})[0]!;
    await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const route of ["sync", "soffice"] as const) for (const direction of ["tbRl", "btLr"]) it(`grows automatic rows to fit vertical text (${direction}, ${route})`, async () => {
  const result = await convert(document([direction], run("ABCDEF"), null), route);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
  const rect = display.paths[0]!.segments[0]!;
  assert.equal(rect.kind, "rect");
  if (rect.kind !== "rect") return;
  assert.ok(rect.height > 40);
  for (const glyph of display.glyphs.slice(0, 6)) {
    assert.ok(glyph.matrix[5] > rect.y && glyph.matrix[5] < rect.y + rect.height);
  }
  assert.ok(display.glyphs[6]!.matrix[5] < rect.y);
});

for (const route of ["sync", "soffice"] as const) it(`retains cell directions in repeated headers after a page break (${route})`, async () => {
  const parts = readZipArchiveEntries(document(["tbRl", "btLr"], run("ABCDEF"), 1500));
  let xml = new TextDecoder().decode(parts.get("word/document.xml"));
  const first = xml.indexOf("<w:tr>"), end = xml.indexOf("</w:tr>") + "</w:tr>".length;
  const row = xml.slice(first, end), header = row.replace("<w:trPr>", "<w:trPr><w:tblHeader/>");
  xml = xml.slice(0, first) + header + row.replace('w:val="1500"', 'w:val="6000"').repeat(2) + xml.slice(end);
  const result = await convert(createStoredZipArchive({"word/document.xml": new TextEncoder().encode(xml)}), route);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(result.output);
  assert.equal(pdf.pageCount, 2);
  const headers = [0, 1].map(page => pdf.getPage(page).evaluateDisplayList().glyphs.slice(0, 12));
  assert.deepEqual(headers[0]!.map(g => g.matrix), headers[1]!.map(g => g.matrix));
  assert.equal(headers[1]![0]!.matrix[1], -1);
  assert.equal(headers[1]![6]!.matrix[1], 1);
});
