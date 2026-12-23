import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli, readZipArchiveEntries } from "./index.js";
import recorded from "./fixtures/odt-relative-tabs/expected.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;

// Original inputs and compact PDF anchors/resolved DOCX stops recorded with
// @matbee/libreoffice-converter 2.7.2 WASM. Compare relative PDF coordinates:
// Writer's independent 0.1pt text-origin offset is not a tab-layout difference.
// False/negative default-grid PDFs have a separately owned zero-stop defect.
for (const sample of recorded) for (const format of ["pdf", "docx"] as const) {
  if (format === "pdf" && !sample.pdf) continue;
  it(`resolves paragraph-relative tabs in ${format}: ${sample.file}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-relative-tabs/${sample.file}`, import.meta.url)));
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
      if (format === "pdf") {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
        assert.equal(page.width, 612); assert.equal(page.height, 792);
        const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
        assert.equal(lines.length, 3);
        const origin = lines[1]![0]!.matrix[4], referenceOrigin = sample.pdf![1]![0]!;
        for (const [row, line] of lines.entries()) {
          const label = sample.labels[row]!;
          assert.equal(line.map(glyph => glyph.unicode).join(""), label + sample.values[row]);
          for (const [column, index] of [0, label.length].entries()) {
            const actual = line[index]!.matrix[4] - origin, expected = sample.pdf![row]![column]! - referenceOrigin;
            assert.ok(Math.abs(actual - expected) < 0.15, `row ${row}, anchor ${column}: ${actual} != ${expected}`);
          }
        }
        assert.ok(glyphs.every(glyph => glyph.fontSize === 18));
        for (const glyph of glyphs) assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
      } else {
        const parts = readZipArchiveEntries(output);
        const nodes = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name))))];
        const paragraphs = nodes("word/document.xml").filter(node => node.localName === "p");
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(node => node.localName === "r").flatMap(run => run.children).map(node => node.localName === "tab" ? "\t" : node.text).join("")), sample.labels.map((label, row) => `${label}\t${sample.values[row]}`));
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(node => node.localName === "tab" && attribute(node, "pos")).map(node => [Number(attribute(node, "pos")), attribute(node, "val")])), sample.stops);
        assert.equal(Number(attribute(nodes("word/settings.xml").find(node => node.localName === "defaultTabStop")!, "val")), sample.interval);
      }
    } finally {await fs.destroy();}
  });
}

for (const format of ["pdf", "docx"] as const) for (const failure of ["output limit", "cancel publication"] as const) {
  it(`preserves relative-tab input and previous ${format} on ${failure}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-relative-tabs/${recorded[0]!.file}`, import.meta.url)));
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
    const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort();
      return backing.publish!(...args);
    }};
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, `/input.${format}`, previous);
      await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.odt"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write() {}}}));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.odt"].sort());
    } finally {await backing.destroy();}
  });
}
