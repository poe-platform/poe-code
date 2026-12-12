import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, resolvePageFonts } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";

// Actual LibreOffice WASM 24.8.8.0.0 from @matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Compare outlines relative to
// each glyph origin: the independently known page offsets are outside this test.
for (const mode of ["command", "sync"] as const) for (const style of ["regular", "bold", "italic", "bolditalic"])
it(`embeds the WASM Courier New ${style} glyph outlines (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/courier-outlines/${style}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "", output: Uint8Array;
    if (mode === "sync") {
      const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.docx"), original);
      output = files.get("/input.pdf")!;
    } else {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      output = await readFuseFile(fs, "/input.pdf");
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(output), page = pdf.getPage(0);
    const expected = PdfDocument.load(readFileSync(new URL(`./fixtures/courier-outlines/${style}.pdf`, import.meta.url))).getPage(0).evaluateDisplayList().glyphs;
    const actual = page.evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.extractText("raw").trim(), "HiMm0123");
    assert.equal([...resolvePageFonts(pdf.cos, page.getResourcesDict()).values()].filter(font => font.embeddedTrueType).length, 1, "only the used face is embedded");
    assert.equal(actual.length, expected.length);
    for (const [index, glyph] of actual.entries()) {
      const reference = expected[index]!;
      assert.equal(glyph.unicode, reference.unicode);
      assert.equal(glyph.fontSize, 24);
      assert.ok(Math.abs(glyph.advanceWidth - 14.4) < 0.001, "preserve Courier's existing 600-unit advance");
      assert.ok(glyph.outline?.segments.length, "glyph must have embedded outlines");
      const outline = glyph.outline.segments, target = reference.outline!.segments;
      assert.equal(outline.length, target.length, `${glyph.unicode} contour count`);
      for (const [at, segment] of outline.entries()) for (const [key, value] of Object.entries(segment)) {
        const other = target[at]![key as keyof typeof segment];
        if (typeof value === "number") {
          const axis = key.startsWith("x") ? 4 : 5;
          assert.ok(typeof other === "number" && Math.abs(value - glyph.matrix[axis]! - (other - reference.matrix[axis]!)) < 0.001, `${glyph.unicode} ${key} outline`);
        } else assert.equal(value, other);
      }
    }
  } finally { await fs.destroy(); }
});
