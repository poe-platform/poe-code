import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(files.get("/input.docx"), input);
    const bytes = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    const independent = await PDFDocument.load(bytes);
    const contents = independent.getPage(0).node.Contents();
    assert.ok(contents instanceof PDFRawStream || contents instanceof PDFArray);
    const streams = contents instanceof PDFRawStream ? [contents]
      : Array.from({length: contents.size()}, (_, index) => contents.lookup(index, PDFRawStream));
    for (const stream of streams) {
      const operators = new TextDecoder().decode(decodePDFRawStream(stream).decode());
      assert.ok(!operators.includes("NaN") && !operators.includes("Infinity"), "PDF paint coordinates must be finite");
    }
    const display = pdf.getPage(0).evaluateDisplayList();
    for (const glyph of display.glyphs) assert.ok(glyph.matrix.every(Number.isFinite), "glyph matrix must be finite");
    return {display, independent};
  } finally {await fs.destroy();}
}

// Recorded actual LibreOffice WASM PDFs from @matbee/libreoffice-converter 2.7.2
// (LibreOfficeDev 24.8.8.0.0). Compare displacement within the table line;
// absolute paragraph placement is independent of script formatting.
for (const route of ["command", "file", "async", "sync"]) for (const kind of ["inherited", "reset", "bolditalic", "split"]) {
  it(`preserves table superscript against LibreOffice WASM (${route}, ${kind})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-superscript/${kind}.docx`, import.meta.url)));
    const {display} = await convert(input, route);
    const reference = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/docx-table-superscript/${kind}-wasm.pdf`, import.meta.url)))).getPage(0).evaluateDisplayList();
    const actual = display.glyphs.filter(g => g.unicode.trim());
    const expected = reference.glyphs.filter(g => g.unicode.trim());
    assert.equal(actual.map(g => g.unicode).join(""), expected.map(g => g.unicode).join(""));
    if (kind === "reset") for (let index = 0; index < expected.length; index++) {
      assert.ok(Math.abs(actual[index]!.matrix[4] - expected[index]!.matrix[4]) < 0.2, `${index}: ordinary table text position`);
    }
    if (kind !== "reset") {
      const reset = new Uint8Array(await readFile(new URL("./fixtures/docx-table-superscript/reset.docx", import.meta.url)));
      const control = (await convert(reset, route)).display;
      assert.deepEqual(display.paths, control.paths, "superscript preserves table geometry");
      assert.deepEqual(actual.filter(g => g.unicode === "S").map(g => g.baselineY), control.glyphs.filter(g => g.unicode === "S").map(g => g.baselineY), "following story stays anchored");
    }
    for (let index = 0; index < expected.length; index++) {
      const a = actual[index]!, e = expected[index]!;
      assert.equal(a.fontSize, e.fontSize, `${index}: ${a.unicode} size`);
      if (Math.abs(e.baselineY - expected[0]!.baselineY) < 8) assert.ok(Math.abs((a.baselineY - actual[0]!.baselineY) - (e.baselineY - expected[0]!.baselineY)) < 0.02, `${index}: ${a.unicode} rise`);
      if (a.unicode === "X" || a.unicode === "Y") {
        const nextActual = actual[index + 1]!, nextExpected = expected[index + 1]!;
        assert.ok(Math.abs((nextActual.matrix[4] - a.matrix[4]) - (nextExpected.matrix[4] - e.matrix[4])) < 0.15, `${a.unicode} advance`);
        assert.equal(a.fontName?.includes("Bold"), kind === "bolditalic");
        assert.equal(a.fontName?.includes("Italic") || a.fontName?.includes("Oblique"), kind === "bolditalic");
      }
    }
  });
}
