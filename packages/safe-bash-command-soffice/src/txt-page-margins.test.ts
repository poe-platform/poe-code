import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
for (const route of ["command", "file", "sync", "async"] as const) {
  async function convert(input: Uint8Array, extension = "txt") {
    const path = `/input.${extension}`, files = new Map([[path, input.slice()]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, path, input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", path];
    const stdout = { async write() {} }, diagnostic = { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } };
    try {
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr: diagnostic})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr: diagnostic});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(files.get(path), input);
      assert.deepEqual(await readFuseFile(fs, path), input);
      return PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    } finally { await fs.destroy(); }
  }

  for (const name of route === "command" || route === "file" ? ["txt-simple", "txt-no-blank", "txt-unicode"] : ["txt-simple", "txt-no-blank"]) it(`uses Writer TXT margins and first baseline: ${name} (${route})`, async () => {
    // Actual @matbee/libreoffice-converter 2.7.2 WASM output (LibreOffice 24.8.8).
    const input = new Uint8Array(await readFile(new URL(`./fixtures/txt-page-margins/${name}.txt`, import.meta.url)));
    const reference = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/txt-page-margins/${name}.pdf`, import.meta.url))));
    const actual = await convert(input), glyph = actual.getPage(0).evaluateDisplayList().glyphs[0]!;
    const expected = reference.getPage(0).evaluateDisplayList().glyphs[0]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected.matrix[4]) < 0.1, `x: ${glyph.matrix[4]} vs ${expected.matrix[4]}`);
    const top = actual.getPage(0).height - glyph.baselineY, expectedTop = reference.getPage(0).height - expected.baselineY;
    assert.ok(Math.abs(top - expectedTop) < 0.1, `baseline from top: ${top} vs ${expectedTop}`);
    assert.equal(glyph.fontSize, 10);
  });

  it(`wraps TXT at both 2cm side margins (${route})`, async () => {
    for (const count of [81, 82]) {
      const page = (await convert(encode("A".repeat(count) + " B"))).getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      const last = glyphs.at(-1)!;
      assert.equal(last.unicode, "B");
      assert.equal(last.baselineY === glyphs[0]!.baselineY, count === 81);
      assert.ok(glyphs.every(g => g.matrix[4] >= 56.7 && g.matrix[4] + g.advanceWidth <= page.width - 56.7 + 0.01));
    }
  });

  it(`keeps wrapped TXT inside the bottom margin and restarts at the top margin (${route})`, async () => {
    // One paragraph isolates page geometry from inter-paragraph spacing.
    const word = "A".repeat(82);
    for (const count of [58, 59]) {
      const pdf = await convert(encode(Array<string>(count).fill(word).join(" ")));
      assert.equal(pdf.pageCount, count === 58 ? 1 : 2);
      const first = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(new Set(first.map(g => g.baselineY)).size, 58);
      assert.ok(first.at(-1)!.baselineY >= 56.7);
      assert.ok(first.at(-1)!.baselineY < 56.7 + 24);
      if (count === 59) {
        const next = pdf.getPage(1).evaluateDisplayList().glyphs;
        assert.equal(next.map(g => g.unicode).join(""), word);
        assert.equal(next[0]!.baselineY, first[0]!.baselineY);
        assert.equal(next[0]!.matrix[4], first[0]!.matrix[4]);
      }
    }
  });

  it(`preserves authored DOCX geometry and the Markdown fallback (${route})`, async () => {
    const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="20"/></w:rPr><w:t>Marker</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1440" w:top="720" w:bottom="1440"/></w:sectPr></w:body></w:document>')});
    const page = (await convert(input, "docx")).getPage(0), glyph = page.evaluateDisplayList().glyphs[0]!;
    assert.equal(glyph.matrix[4], 90.1);
    assert.ok(Math.abs(page.height - glyph.baselineY - 44.35) < 0.01);
    const markdown = (await convert(encode("Marker"), "md")).getPage(0), fallback = markdown.evaluateDisplayList().glyphs[0]!;
    assert.equal(fallback.matrix[4], 54);
    assert.equal(markdown.height - fallback.baselineY, 72);
  });
}
