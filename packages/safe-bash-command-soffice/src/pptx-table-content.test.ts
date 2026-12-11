import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.pptx"]),
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.pptx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decoder.decode(entry.name)), ["input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally { await fs.destroy(); }
}

for (const [rows, columns] of [[2, 2], [3, 1]] as const)
  it(`exports the original ${rows}x${columns} table cells exactly once without inventing a slide title`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-table-${rows}x${columns}.pptx`, import.meta.url)));
    const pdf = await convert(input);
    assert.equal(pdf.pageCount, 1);
    const expected = Array.from({ length: rows }, (_, row) =>
      Array.from({ length: columns }, (_, column) => `Cell ${row + 1}${column + 1}`)).flat();
    // Selectable glyphs must contain only authored cell content, without a
    // duplicated first row or a tab rendered as a question-mark heading.
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), expected.join(""));
    const text = pdf.extractText();
    for (const cell of expected) assert.equal(text.split(cell).length - 1, 1, text);
  });

for (const positionedTitle of [false, true])
  it(`preserves an independent ${positionedTitle ? "positioned" : "fallback"} title and text box alongside a table`, async () => {
    const placement = '<p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="5486400" cy="914400"/></a:xfrm></p:spPr>';
    const title = `<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>${positionedTitle ? placement : ""}<p:txBody><a:bodyPr/><a:p><a:r><a:t>Authored title</a:t></a:r></a:p></p:txBody></p:sp>`;
    const body = `<p:sp>${placement}<p:txBody><a:bodyPr/><a:p><a:r><a:t>Independent text box</a:t></a:r></a:p></p:txBody></p:sp>`;
    const table = '<p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Only cell</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame>';
    const input = createStoredZipArchive({
      "ppt/slides/slide1.xml": encoder.encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${table}${title}${body}</p:spTree></p:cSld></p:sld>`)
    });
    const pdf = await convert(input);
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""),
      "Authored titleIndependent text boxOnly cell");
  });
