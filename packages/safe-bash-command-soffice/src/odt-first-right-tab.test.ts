import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import recorded from "./fixtures/odt-first-right-tab/expected.json" with {type: "json"};

// Exact inputs and glyph origins recorded with @matbee/libreoffice-converter
// 2.7.2 WASM. Both overflow flags are false. Compare relative X to exclude the
// known 0.1pt body-origin difference; the 252pt stop is an exact-fit control.
for (const sample of recorded) {
  it(`fits the first ODT right tab at ${sample.stop}pt against the paragraph edge`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-first-right-tab/${sample.file}`, import.meta.url)));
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
        assert.ok(Math.abs(row[5]!.matrix[4] - row[0]!.matrix[4] - (value.origin[0]! - label.origin[0]!)) < 0.051);
        assert.ok(Math.abs(792 - row[0]!.baselineY - label.origin[1]!) < 0.051);
        // All five glyphs keep their 10.8pt Courier advance, including the
        // last glyph at the capped edge. Reset retains its authored stop.
        for (let glyph = 6; glyph < row.length; glyph++)
          assert.ok(Math.abs(row[glyph]!.matrix[4] - row[glyph - 1]!.matrix[4] - 10.8) < 0.051);
      }
      assert.ok(glyphs.every(g => g.fontSize === 18 && g.fontName === "LiberationMono"));
      for (const glyph of glyphs) assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
    } finally {await fs.destroy();}
  });
}

it("preserves the uncapped first right tab in editable DOCX", async () => {
  const sample = recorded.at(-1)!;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-first-right-tab/${sample.file}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const nodes = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name))))];
    const paragraphs = nodes("word/document.xml").filter(node => node.localName === "p");
    assert.equal(paragraphs.length, 3);
    for (const paragraph of paragraphs) {
      const tabs = [...elements(paragraph)].filter(node => node.localName === "tab");
      assert.equal(tabs.filter(node => node.attributes.length === 0).length, 1);
      assert.deepEqual(tabs.filter(node => attribute(node, "pos")).map(node => [attribute(node, "val"), Number(attribute(node, "pos"))]), [["right", 7200]]);
    }
    assert.equal(attribute(nodes("word/settings.xml").find(node => node.localName === "defaultTabStop")!, "val"), "960");
  } finally {await fs.destroy();}
});

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;
