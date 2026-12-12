import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0.
// PyMuPDF extracted text, top-origin baseline, size and corresponding PDF font from the WASM PDFs.
const cases: {name: string; lines: [string, number, number, string][]}[] = JSON.parse(await readFile(
  new URL("./fixtures/odt-serif-metrics/baselines.json", import.meta.url), "utf8"));
for (const route of ["command", "file"] as const) for (const {name, lines} of cases)
  it(`matches Writer font metrics and accumulated paragraph flow: ${name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-serif-metrics/${name}.odt`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"];
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), lines.map(([text]) => text).join(""));
      let offset = 0;
      for (const [text, baseline, size, font] of lines) {
        for (const glyph of glyphs.slice(offset, offset + text.length)) {
          assert.ok(Math.abs(page.height - glyph.baselineY - baseline) <= 0.002,
            `${text}: expected baseline ${baseline}, got ${page.height - glyph.baselineY}`);
          assert.equal(glyph.fontSize, size);
          assert.equal(glyph.fontName, font);
        }
        offset += text.length;
      }
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    } finally { await fs.destroy(); }
  });

