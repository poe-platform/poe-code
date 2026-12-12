import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { parseContentOperators, PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0 geometry, in points from the page top.
for (const [size, firstY, pitch] of [[10, 81.4, 11.5], [12, 83.25, 13.8], [24, 94.55, 27.6]] as const)
for (const mode of ["command", "sync"] as const) for (const widths of [[144, 144], [72, 216], [144]]) {
  it(`retains borderless RTF table rows and widths ${widths} at ${size}pt (${mode})`, async () => {
    const rows = (widths.length === 1 ? [["A1"]] : [["A1", "B1"], ["A2", "B2"]]).map(row => row.slice(0, widths.length));
    let edge = 0;
    const definition = widths.map(width => `\\cellx${(edge += width) * 20}`).join("");
    const source = size === 12 && widths[0] === 144 && widths.length === 2 ? new Uint8Array(readFileSync(new URL("./fixtures/rtf-content-table.rtf", import.meta.url))) : new TextEncoder().encode(String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}\f0\fs${size * 2} ` + rows.map(row => String.raw`\trowd\trgaph0\trleft0` + definition + String.raw`\pard\intbl ` + row.map(cell => `${cell}\\cell `).join("") + String.raw`\row`).join("") + String.raw`\pard After table\par}`);
    const args = ["--convert-to", 'pdf:writer_pdf_Export:{"UseTaggedPDF":true}', "/input.rtf"];
    let output: Uint8Array;
    if (mode === "sync") {
      const files = new Map([["/input.rtf", source.slice()]]);
      const result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/input.pdf")!;
      assert.deepEqual(files.get("/input.rtf"), source);
    } else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", source);
      const command = createSofficeCommand();
      const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), source);
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), rows.flat().join("") + "After table");
    const first = glyphs[0]!, after = glyphs[widths.length * rows.length * 2]!;
    if (mode === "command") assert.ok(Math.abs(first.baselineY - (792 - firstY)) < 0.2, `first baseline ${792 - first.baselineY} != ${firstY}`);
    assert.ok(glyphs.every(g => g.fontSize === size));
    assert.ok(after.baselineY < first.baselineY, "following paragraph must be below the table");
    if (widths.length === 2) {
      const secondRow = glyphs[4]!;
      assert.ok(secondRow.baselineY < first.baselineY, "second row must be below the first");
      if (mode === "command") assert.ok(Math.abs(first.baselineY - secondRow.baselineY - pitch) < 0.2, `row pitch ${first.baselineY - secondRow.baselineY} != ${pitch}`);
      assert.ok(after.baselineY < secondRow.baselineY, "following paragraph must be below the second row");
      assert.equal(secondRow.matrix[4], first.matrix[4]);
      assert.equal(glyphs[2]!.baselineY, first.baselineY);
      assert.equal(glyphs[2]!.matrix[4] - first.matrix[4], widths[0]);
      assert.equal(glyphs[6]!.matrix[4] - secondRow.matrix[4], widths[0]);
    }
    // Recorded LibreOffice WASM origins: 72.1pt, then each authored column width.
    let expectedX = 72.1;
    for (let cell = 0; cell < widths.length; cell++) {
      assert.ok(Math.abs(glyphs[cell * 2]!.matrix[4] - expectedX) <= 0.2,
        `cell ${cell}: expected X ${expectedX}, got ${glyphs[cell * 2]!.matrix[4]}`);
      expectedX += widths[cell]!;
    }
    assert.equal(after.matrix[4], 72);
    assert.ok([...parseContentOperators(pdf.getPage(0).getRawContentStream())].every(command => !["S", "W", "W*"].includes(command.operator)), "borderless auto-height tables must not acquire borders or clip text");
    const tagged = await PDFDocument.load(output);
    const root = tagged.catalog.lookup(PDFName.of("StructTreeRoot"), PDFDict);
    const document = tagged.context.lookup(root.lookup(PDFName.of("K"), PDFArray).get(0), PDFDict);
    const children = document.lookup(PDFName.of("K"), PDFArray);
    assert.equal(children.size(), 2, "one table followed by one paragraph");
    const table = tagged.context.lookup(children.get(0), PDFDict);
    assert.equal(table.lookup(PDFName.of("S"), PDFName).decodeText(), "Table");
    const tableRows = table.lookup(PDFName.of("K"), PDFArray);
    assert.equal(tableRows.size(), rows.length);
    for (const rowRef of tableRows.asArray()) {
      const row = tagged.context.lookup(rowRef, PDFDict);
      assert.equal(row.lookup(PDFName.of("S"), PDFName).decodeText(), "TR");
      assert.equal(row.lookup(PDFName.of("K"), PDFArray).size(), widths.length);
    }
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`keeps RTF table source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-content-table.rtf", import.meta.url))), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), reason = new Error("cancel RTF table conversion");
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

it("keeps empty cells, styles, page breaks and repeated RTF inputs separate", async () => {
  const fs = createMemoryFuseFileSystem();
  const row = String.raw`\trowd\cellx1440\cellx5760\intbl\cell {\b Bold}\cell\row`;
  const input = new TextEncoder().encode(`{\\rtf1 ${row}\\page ${row}\\pard After\\par}`);
  await writeFuseFile(fs, "/one.rtf", input);
  await writeFuseFile(fs, "/two.rtf", new TextEncoder().encode(String.raw`{\rtf1 Plain\par}`));
  const command = createSofficeCommand();
  const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/one.rtf", "/two.rtf", "/one.rtf"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/one.pdf"));
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), page ? "BoldAfter" : "Bold");
    assert.ok(glyphs.slice(0, 4).every(g => g.fontName?.includes("Bold")));
    assert.equal(glyphs[0]!.matrix[4], 144);
  }
  assert.equal(PdfDocument.load(await readFuseFile(fs, "/two.pdf")).extractText().trim(), "Plain");
  assert.deepEqual(await readFuseFile(fs, "/one.rtf"), input);
});
