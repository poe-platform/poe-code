import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import recorded from "./fixtures/odt-center-tab-fit/expected.json" with {type: "json"};

// Exact inputs and glyph origins recorded with @matbee/libreoffice-converter
// 2.7.2 WASM, both overflow flags false. 180pt and 225pt control ordinary and
// exact-fit centering; Reset controls the unindented paragraph in every input.
// Compare relative X to exclude the known 0.1pt body-origin difference.
for (const sample of recorded) for (const format of ["pdf", "docx"]) {
  it(`fits the first centered ODT tab in ${format}: ${sample.stop}pt`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-center-tab-fit/${sample.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const output = await readFuseFile(fs, `/input.${format}`);
      if (format === "pdf") {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
        assert.equal(page.width, 612); assert.equal(page.height, 792);
        const rows = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
        assert.deepEqual(rows.map(row => row.map(g => g.unicode).join("")), ["First12.34", "Reset56.78", "Again90.12"]);
        for (const [index, row] of rows.entries()) {
          const label = sample.spans[index * 2]!, value = sample.spans[index * 2 + 1]!;
          assert.ok(Math.abs(row[5]!.matrix[4] - row[0]!.matrix[4] - (value.origin[0]! - label.origin[0]!)) < 0.01, `${label.text} tab anchor`);
          assert.ok(Math.abs(792 - row[0]!.baselineY - label.origin[1]!) < 0.01, `${label.text} baseline`);
          for (let character = 1; character < 5; character++)
            assert.ok(Math.abs(row[5 + character]!.matrix[4] - row[5]!.matrix[4] - character * 10.8) < 0.01);
        }
        assert.ok(glyphs.every(g => g.fontSize === 18 && g.fontName === "LiberationMono"));
        for (const glyph of glyphs) assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
      } else {
        // Editable exports keep the typed authored stop, even beyond the edge.
        const parts = readZipArchiveEntries(output);
        const nodes = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name))))];
        for (const paragraph of nodes("word/document.xml").filter(node => node.localName === "p")) {
          const tabs = [...elements(paragraph)].filter(node => node.localName === "tab");
          assert.equal(tabs.filter(node => node.attributes.length === 0).length, 1);
          assert.deepEqual(tabs.filter(node => attribute(node, "pos")).map(node => [attribute(node, "val"), Number(attribute(node, "pos"))]), [["center", sample.stop * 20]]);
        }
        assert.equal(attribute(nodes("word/settings.xml").find(node => node.localName === "defaultTabStop")!, "val"), "960");
      }
    } finally {await fs.destroy();}
  });
}

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;
