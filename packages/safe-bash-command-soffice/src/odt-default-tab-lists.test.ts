import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import recorded from "./fixtures/odt-default-tab-lists/expected.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;
const texts = ["First\t12.34", "Second\t5.67\t89.01", "Again\t890.12"];

// Exact inputs and compact results recorded with @matbee/libreoffice-converter
// 2.7.2 WASM. Paragraph defaults supply the interval, never custom stop lists;
// identical lists on named styles remain effective. No live reference runtime.
for (const sample of recorded) for (const format of ["docx", "pdf"] as const) {
  if (format === "pdf" && !sample.pdf) continue;
  it(`uses the recorded default/custom tab distinction in ${format}: ${sample.file}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-default-tab-lists/${sample.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.odt"].sort());
      const output = await readFuseFile(fs, `/input.${format}`);
      if (format === "docx") {
        const parts = readZipArchiveEntries(output);
        const nodes = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name))))];
        assert.equal(attribute(nodes("word/settings.xml").find(node => node.localName === "defaultTabStop")!, "val"), sample.distance);
        const paragraphs = nodes("word/document.xml").filter(node => node.localName === "p");
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(node => node.localName === "r").flatMap(run => run.children).map(node => node.localName === "tab" ? "\t" : node.text).join("")), texts);
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(node => node.localName === "tab" && attribute(node, "pos")).map(node => ({val: attribute(node, "val"), pos: attribute(node, "pos"), leader: attribute(node, "leader") ?? "none"}))), texts.map(() => sample.stops));
      } else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const rows = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
        assert.deepEqual(rows.map(row => row.map(glyph => glyph.unicode).join("")), texts.map(text => text.split("\t").join("")));
        assert.ok(glyphs.every(glyph => glyph.fontSize === 18 && glyph.fontName === sample.pdf!.font));
        for (const [index, row] of rows.entries()) {
          let offset = 0;
          const anchors = texts[index]!.split("\t").slice(0, -1).map(part => {offset += part.length; return Math.fround(row[offset]!.matrix[4]);});
          assert.deepEqual(anchors, sample.pdf!.anchors[index]);
        }
      }
    } finally {await fs.destroy();}
  });
}
