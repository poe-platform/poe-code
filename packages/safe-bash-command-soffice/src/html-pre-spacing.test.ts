import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import cases from "./html-pre-spacing-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Only the closing
// PRE paragraph gets the default 14.15pt lower gap; internal lines stay tight.
// Explicit lower margins override that default, including zero.
for (const sample of cases) test(`HTML pre closing spacing matches recorded Writer output: ${sample.name}`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const format of ["txt", "pdf"]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "txt") assert.equal(new TextDecoder().decode(output), sample.text);
      else {
        const pdf = PdfDocument.load(output), page = pdf.getPage(0);
        assert.equal(pdf.pageCount, 1);
        const lines = new Map<number, string>();
        for (const glyph of page.evaluateDisplayList().glyphs) {
          lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
        }
        assert.deepEqual([...lines.values()], sample.text.trimEnd().split("\n").filter(Boolean));
        assert.deepEqual([...lines.keys()].map(y => Math.round((page.height - y) * 100) / 100), sample.baselines);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    }
  } finally {await fs.destroy();}
});
