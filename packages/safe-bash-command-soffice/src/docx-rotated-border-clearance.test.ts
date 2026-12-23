import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import origins from "./fixtures/docx-rotated-border-origins.json" with {type: "json"};

const border = (edge: string, width: number) => `<w:${edge} w:val="${width ? "single" : "nil"}" w:sz="${width * 8}"/>`;
function document(direction: string, borders: string, {padding = 5, size = 12, alignment = "top", rows = 1, cellBorders = "", inherited = "", height = 90, text = "Ab12"} = {}) {
  const paragraph = (text: string, size: number) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/></w:rPr>${text.split("\n").map(line => `<w:t>${line}</w:t>`).join("<w:br/>")}</w:r></w:p>`;
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:style w:type="table" w:default="1" w:styleId="Base"><w:tblPr><w:tblBorders>${inherited}</w:tblBorders></w:tblPr></w:style></w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${Array.from({length: rows}, () => `<w:tr><w:trPr><w:trHeight w:val="${height * 20}" w:hRule="exact"/></w:trPr>${[direction, "lrTb"].map((direction, column) => `<w:tc><w:tcPr><w:textDirection w:val="${direction}"/><w:vAlign w:val="${alignment}"/><w:tcBorders>${column ? "" : cellBorders}</w:tcBorders><w:tcMar>${["top", "bottom", "left", "right"].map(edge => `<w:${edge} w:w="${padding * 20}"/>`).join("")}</w:tcMar></w:tcPr>${paragraph(column ? "Control" : text, column ? 12 : size)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8}), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual(buffered ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)).sort(), ["/input.docx", "/input.pdf"]);
    return PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy(); await backing.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM origins, in page-top
// coordinates: direction, font size, border width, padding, text X/Y, control X/Y.
// The borderless Writer rounding (~0.1pt) is independent of border clearance.
for (const route of ["command", "sync"] as const) for (const direction of ["tbRl", "btLr", "lrTb"])
it(`matches recorded border origins and preserves glyph advances (${route}, ${direction})`, async () => {
  for (const size of [12, 24]) for (const padding of [0, 5]) {
    let control: Awaited<ReturnType<typeof convert>> | undefined;
    for (const row of origins.filter(row => row[0] === direction && row[1] === size && row[3] === padding)) {
      const width = Number(row[2]);
      const display = await convert(document(direction, ["top", "bottom", "left", "right", "insideH", "insideV"].map(edge => border(edge, width)).join(""), {size, padding}), route);
      control ??= display;
      assert.equal(display.glyphs.map(g => g.unicode).join(""), "Ab12Control");
      for (const [index, x, y] of [[0, Number(row[4]), Number(row[5])], [4, Number(row[6]), Number(row[7])]] as const) {
        assert.ok(Math.abs(display.glyphs[index]!.matrix[4] - x) < 0.15, `${width}pt border: X origin`);
        assert.ok(Math.abs(792 - display.glyphs[index]!.matrix[5] - y) < 0.15, `${width}pt border: Y origin`);
      }
      for (const [index, glyph] of display.glyphs.entries()) {
        assert.equal(glyph.fontSize, index < 4 ? size : 12);
        assert.equal(glyph.fontName, "LiberationSans");
        assert.deepEqual(glyph.matrix.slice(0, 4), control.glyphs[index]!.matrix.slice(0, 4));
        if (index < 4) for (const axis of [4, 5]) assert.ok(Math.abs(glyph.matrix[axis]! - display.glyphs[0]!.matrix[axis]! - control.glyphs[index]!.matrix[axis]! + control.glyphs[0]!.matrix[axis]!) < 0.002);
      }
      if (direction === "tbRl") assert.deepEqual(display.glyphs[0]!.clipRect, [90 + width / 2, 630 + padding, 210 + width / 2, 720 - padding - width]);
    }
  }
});

for (const route of ["file", "async"] as const) it(`applies tbRlV clearance through ${route}`, async () => {
  const display = await convert(document("tbRlV", border("top", 4)), route);
  assert.equal(display.glyphs[0]!.matrix[5], 711);
});

for (const route of ["command", "sync"] as const) {
  it(`resolves outer, shared, inherited and cell borders once (${route})`, async () => {
    for (const direction of ["tbRl", "tbRlV"]) for (const alignment of ["top", "center", "bottom"]) {
      const options = {rows: 3, alignment};
      const display = await convert(document(direction, border("top", 0.5) + border("insideH", 2) + border("bottom", 4), options), route);
      for (const [row, width] of [0.5, 2, 2].entries()) assert.equal(display.glyphs[row * 11]!.matrix[5], 715 - row * 90 - width);
    }
    const direct = await convert(document("tbRl", border("top", 4)), route);
    assert.deepEqual(await convert(document("tbRl", "", {inherited: border("top", 4)}), route), direct);
    assert.deepEqual((await convert(document("tbRl", border("top", 0.5), {cellBorders: border("top", 4)}), route)).glyphs, direct.glyphs);
    const plain = await convert(document("tbRl", ""), route);
    assert.deepEqual(await convert(document("tbRl", border("top", 0), {inherited: border("top", 4)}), route), plain);
    assert.deepEqual((await convert(document("tbRl", border("bottom", 4)), route)).glyphs, plain.glyphs);
    const shared = await convert(document("tbRl", border("insideH", 0.5), {rows: 2, cellBorders: border("bottom", 4)}), route);
    assert.equal(shared.glyphs[11]!.matrix[5], 621, "preceding cell bottom wins the shared boundary");
  });
  it(`wraps and clips within the border-cleared extent (${route})`, async () => {
    const options = {size: 24, height: 100, text: "Alpha beta gamma delta"};
    const display = await convert(document("tbRl", border("top", 4), options), route);
    const explicit = await convert(document("tbRl", border("top", 4), {...options, text: "Alpha\nbeta\ngamma\ndelta"}), route);
    // Soft-wrap spaces add text operators; compare glyphs, not operator indices.
    assert.deepEqual(display.glyphs.filter(g => g.unicode.trim()).map(({textShow: _textShow, ...glyph}) => glyph),
      explicit.glyphs.map(({textShow: _textShow, ...glyph}) => glyph));
    assert.deepEqual(display.glyphs[0]!.clipRect, [90, 625, 210, 711]);
    const padded = await convert(document("tbRl", "", {height: 40, text: "Ab12"}), route);
    const bordered = await convert(document("tbRl", border("top", 4), {height: 40, text: "Ab12"}), route);
    assert.equal(new Set(padded.glyphs.slice(0, 4).map(g => g.matrix[4])).size, 1);
    assert.equal(new Set(bordered.glyphs.slice(0, 4).map(g => g.matrix[4])).size, 2, "border clearance participates in wrapping");
  });
}

for (const failure of ["input limit", "output limit", "cancel publication"] as const) it(`preserves source, sentinel and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = document("tbRlV", border("top", 4)), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    await assert.rejects(async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
