import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";
import samples from "./fixtures/odt-leading/wrap.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2: leading changes wrapped line pitch, while
// the first baseline and the single-line controls keep their natural position.
for (const sample of samples) it(`preserves added leading on wrapped ODT text: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-leading/${sample.name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual([...new Set(glyphs.map(g => Math.round((792 - g.baselineY) * 100) / 100))], sample.baselines);
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
    assert.ok(glyphs.every(g => g.fontSize === sample.size));
  } finally {await fs.destroy();}
});
