import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";
import recorded from "./fixtures/odt-tab-over-margin/expected.json" with {type: "json"};

// Actual @matbee/libreoffice-converter 2.7.2 WASM inputs and glyph origins.
// Margin=true must work with either spacing setting. The 180pt stops and the
// unindented Reset paragraph control ordinary alignment. Compare relative X
// because Writer's body origin differs by 0.1pt.
for (const sample of recorded) {
  it(`honors ODT TabOverMargin: ${sample.alignment} ${sample.stop}pt spacing=${sample.overSpacing}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-tab-over-margin/${sample.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      const rows = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
      assert.deepEqual(rows.map(row => row.map(g => g.unicode).join("")), ["First12.34", "Reset56.78", "Again90.12"]);
      for (const [index, row] of rows.entries()) {
        const label = sample.spans[index * 2]!, value = sample.spans[index * 2 + 1]!;
        assert.ok(Math.abs(row[5]!.matrix[4] - row[0]!.matrix[4] - (value.origin[0]! - label.origin[0]!)) < 0.051,
          `${label.text} tab anchor`);
        assert.ok(Math.abs(792 - row[0]!.baselineY - label.origin[1]!) < 0.051, `${label.text} baseline`);
        for (let character = 1; character < 5; character++)
          assert.ok(Math.abs(row[5 + character]!.matrix[4] - row[5]!.matrix[4] - character * 10.8) < 0.051);
      }
      assert.ok(glyphs.every(g => g.fontSize === 18 && g.fontName === "LiberationMono"));
      for (const glyph of glyphs) assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
    } finally {await fs.destroy();}
  });
}
