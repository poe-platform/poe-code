import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import recorded from "./fixtures/odt-header-occupied/recorded.json" with {type: "json"};

// Recorded WASM body baselines isolate occupied header height from header paint.
// No-header pairs retain body metrics; size 11 exercises the default 5 mm frame.
for (const row of recorded.cases) it(`reserves the natural ODT header frame: ${row.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-header-occupied/${row.file}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, row.pages.length);
    for (const [index, expected] of row.pages.entries()) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      assert.deepEqual([page.width, page.height], [612, 792]);
      const header = row.header ? "Header marker" : "";
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), header + expected.map(line => line.text).join(""));
      let offset = header.length;
      for (const line of expected) {
        const actual = page.height - glyphs[offset]!.baselineY;
        assert.ok(Math.abs(actual - line.y) < 0.015, `${row.name} page ${index + 1} ${line.text}: ${actual} != ${line.y}`);
        offset += line.text.length;
      }
    }
  } finally {await fs.destroy();}
});
