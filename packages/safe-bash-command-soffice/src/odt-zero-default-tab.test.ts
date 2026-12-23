import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";
import recorded from "./fixtures/odt-zero-default-tab/expected.json" with {type: "json"};

// Exact inputs and glyph origins recorded with @matbee/libreoffice-converter
// 2.7.2 WASM. TabsRelativeToIndent=false and AlignTabStopPosition=true;
// signed 18pt margins surround an unindented reset, at 36/48/72pt intervals.
for (const sample of recorded) it(`retains the page-origin default tab: ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-zero-default-tab/${sample.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.lines.map(line => line.text).join(""));
    assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 3);
    assert.ok(glyphs.every(g => g.fontName === "LiberationMono" && g.fontSize === 18));
    for (const glyph of glyphs) assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
    // Compare to the reset paragraph's page origin: the engines have a known
    // 0.1pt origin offset, independent of tab selection and signed margins.
    const origin = glyphs[2]!.matrix[4], referenceOrigin = sample.lines[1]!.x[0]!;
    for (const [row, line] of sample.lines.entries()) for (const [column, x] of line.x.entries()) {
      const actual = glyphs[row * 2 + column]!.matrix[4] - origin;
      assert.ok(Math.abs(actual - (x - referenceOrigin)) < 0.001, `${line.text}[${column}]: ${actual} != ${x - referenceOrigin}`);
    }
  } finally {await fs.destroy();}
});
