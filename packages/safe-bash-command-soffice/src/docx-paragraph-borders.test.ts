import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import ordinates from "./fixtures/docx-paragraph-border-ordinate/cases.json" with {type: "json"};
import nativeRight from "./fixtures/paragraph-bottom-border/right-edge-reference.json" with {type: "json"};
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const border = (size = 24, space = 4, color = "FF0000", style = "single") => `<w:pBdr><w:bottom w:val="${style}" w:sz="${size}" w:space="${space}" w:color="${color}"/></w:pBdr>`;
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const document = (body: string, height = 15840) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="${height}"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});

for (const mode of ["sync", "bytes", "file", "soffice", "libreoffice"] as const) {
  async function convert(input: Uint8Array) {
    const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
    const files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const args = ["--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    try {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "bytes" ? await runSofficeCli(args, files)
        : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await (mode === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      const output = mode === "sync" || mode === "bytes" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
      assert.deepEqual(files.get("/doc.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
      if (result.exitCode) assert.deepEqual(output, previous);
      return {output, exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr};
    } finally { await fs.destroy(); }
  }

  it(`preserves the native paragraph border, text coordinates and sizes (${mode})`, async () => {
    for (const variant of ["input", "control"]) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/paragraph-bottom-border/${variant}.docx`, import.meta.url)));
      const result = await convert(input);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(result.output), page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.equal(pdf.pageCount, 1);
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(display.glyphs.map(g => g.unicode).join(""), "AbCdEfAfter paragraph");
      assert.ok(display.glyphs.slice(0, 6).every(g => g.fontSize === 20));
      assert.ok(display.glyphs.slice(6).every(g => g.fontSize === 11));
      assert.equal(display.glyphs[0]!.matrix[4], 72.1);
      assert.equal(display.glyphs[6]!.matrix[4], 72.1);
      // LibreOffice 24.2.7.2: baselines 701.45 and 670.05, red rule
      // x=72..540, y=690..693 (PDF coordinates). Allow the existing font
      // metric differences, while checking appearance independently of text.
      assert.ok(Math.abs(display.glyphs[0]!.baselineY - 701.45) < 2);
      assert.equal(display.paths.length, variant === "input" ? 1 : 0);
      if (variant === "input") {
        assert.ok(Math.abs(display.glyphs[6]!.baselineY - 670.05) < 2);
        const path = display.paths[0]!;
        assert.equal(path.strokeWidth, 3);
        assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b], [1, 0, 0]);
        const [start, end] = path.segments.slice(-2);
        assert.ok(start?.kind === "move" && end?.kind === "line");
        assert.equal(createHash("sha256").update(input).digest("hex"), nativeRight.inputSHA256);
        // The exact native input has a separately recorded actual-WASM right edge.
        const right = Math.max(...nativeRight.reference[0]!.paths[0]!.segments.map(segment => segment.x!));
        assert.equal(start.x, 72); assert.equal(end.x, right);
        assert.equal(start.y, end.y);
        assert.ok(Math.abs(start.y - 691.5) <= 2);
      }
    }
  });

  // File SDK and alias keep the native fixture and one invalid-border check.
  if (mode !== "file" && mode !== "libreoffice") it(`uses the last line and paragraph width, with absent/none controls (${mode})`, async () => {
    for (const style of ["single", "none", "nil", "absent"]) {
      const input = document(paragraph("First</w:t><w:br/><w:t>Last", '<w:ind w:left="720" w:firstLine="360"/>' + (style === "absent" ? "" : border(12, 9, "008000", style))) + paragraph("After"));
      const result = await convert(input);
      assert.equal(result.exitCode, 0, result.stderr);
      const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      assert.equal(display.paths.length, style === "single" ? 1 : 0);
      if (style !== "single") continue;
      const path = display.paths[0]!;
      assert.equal(path.strokeWidth, 1.5);
      assert.ok(Math.abs(path.strokeColor!.g - 128 / 255) < 0.00001);
      // The recorded valid OPC companion resolves to Carlito 11pt. Its actual
      // Writer border is at 683.4pt; keep the historical width/absence checks.
      // This single-member synthetic has current page-array equivalence to that
      // valid OPC companion; it is not itself claimed to be oracle-admitted.
      const reference = ordinates.find(sample => sample.id === "last-line-border")!.reference[0]!.paths[0]!.segments;
      const y = reference.find(segment => segment.kind === "line")!.y!;
      const right = Math.max(...reference.map(segment => segment.x!));
      assert.deepEqual(path.segments.slice(-2), [
        {kind: "move", x: 108, y},
        {kind: "line", x: right, y}
      ]);
    }
  });

  if (mode !== "file" && mode !== "libreoffice") it(`keeps the final line and border on the same page (${mode})`, async () => {
    const filler = paragraph("Filler</w:t><w:br/><w:t>Filler</w:t><w:br/><w:t>Filler");
    // Recorded valid OPC companions use the current Carlito default. The
    // unbordered 4320-twip control fits on one page; 4000 still needs deferral.
    for (const sample of [
      {height: 4320, bordered: false, pages: ["FillerFillerFillerTargetAfter"], borderPage: -1},
      {height: 4320, bordered: true, pages: ["FillerFillerFillerTarget", "After"], borderPage: 0},
      {height: 4000, bordered: false, pages: ["FillerFillerFillerTarget", "After"], borderPage: -1},
      {height: 4000, bordered: true, pages: ["FillerFillerFiller", "TargetAfter"], borderPage: 1}
    ]) {
      const result = await convert(document(filler + paragraph("Target", sample.bordered ? border() : "") + paragraph("After"), sample.height));
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(result.output);
      assert.equal(pdf.pageCount, sample.pages.length);
      for (const [i, text] of sample.pages.entries()) {
        const display = pdf.getPage(i).evaluateDisplayList();
        assert.equal(display.glyphs.map(g => g.unicode).join(""), text);
        assert.equal(display.paths.length, i === sample.borderPage ? 1 : 0);
      }
    }
  });

  if (mode !== "file" && mode !== "libreoffice") it(`draws an empty paragraph border without formatting the next paragraph (${mode})`, async () => {
    const result = await convert(document(paragraph("", border(4, 0, "auto")) + paragraph("After")));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.paths.length, 1);
    assert.equal(display.paths[0]!.strokeWidth, 0.5);
    assert.deepEqual([display.paths[0]!.strokeColor!.r, display.paths[0]!.strokeColor!.g, display.paths[0]!.strokeColor!.b], [0, 0, 0]);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "After");
  });

  for (const properties of mode === "file" || mode === "libreoffice" ? [border(1)] : [border(1), border(24, 32), border(24, 4, "broken"), border(24, 4, "FF0000", "double"), border().replace('w:space="4"', `w:space="${"0".repeat(65)}"`)])
    it(`rejects invalid paragraph borders atomically (${mode}, ${properties})`, async () => {
      const result = await convert(document(paragraph("Target", properties)));
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /border/);
    });

  if (mode !== "file" && mode !== "libreoffice") it(`rejects a border that cannot fit with its final line (${mode})`, async () => {
    const result = await convert(document(paragraph("Target", border(96, 31)), 4000));
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /paragraph border/);
  });
}

for (const failure of ["cancel", "input limit", "output limit"] as const) it(`preserves paragraph border source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(paragraph("Target", border())), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel paragraph border publication");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  try {
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(reason); return fs.publish!(...args);}},
      ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  } finally { await fs.destroy(); }
});
