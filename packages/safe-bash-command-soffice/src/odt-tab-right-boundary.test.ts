import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { openRetainedXml } from "@poe-code/office-xml";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createSofficeCommand, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtTabs } from "./retained-odt-tabs.js";
import recorded from "./fixtures/odt-tab-right-boundary/expected.json" with {type: "json"};

// Exact inputs and glyph anchors recorded with @matbee/libreoffice-converter
// 2.7.2 WASM. Both overflow flags are false; the 180pt stops are controls.
// Compare relative X: Writer's body origin has a known 0.1pt difference.
for (const sample of recorded) for (const format of ["pdf", "docx"]) {
  it(`preserves later ODT tab eligibility in ${format}: ${sample.alignment} ${sample.stop}pt`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-tab-right-boundary/${sample.file}`, import.meta.url)));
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
          assert.ok(Math.abs(row[5]!.matrix[4] - row[0]!.matrix[4] - (value.origin[0]! - label.origin[0]!)) < 0.051);
          assert.ok(Math.abs(792 - row[0]!.baselineY - label.origin[1]!) < 0.051);
        }
        assert.ok(glyphs.every(g => g.fontSize === 18 && g.fontName === "LiberationMono"));
        for (const glyph of glyphs) assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
      } else {
        const parts = readZipArchiveEntries(output);
        const nodes = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name))))];
        const paragraphs = nodes("word/document.xml").filter(node => node.localName === "p");
        for (const paragraph of paragraphs) {
          const tabs = [...elements(paragraph)].filter(node => node.localName === "tab");
          assert.equal(tabs.filter(node => node.attributes.length === 0).length, 1);
          assert.deepEqual(tabs.filter(node => attribute(node, "pos")).map(node => [attribute(node, "val"), Number(attribute(node, "pos"))]), [["left", 240], [sample.alignment, sample.stop * 20]]);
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

it("keeps the first stored stop beyond the edge and retains authored stops for editable formats", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource('<office:document-content><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="48pt"><style:tab-stops><style:tab-stop style:position="360pt" style:type="right"/><style:tab-stop style:position="400pt" style:type="center"/></style:tab-stops></style:paragraph-properties></style:style></office:automatic-styles><office:body><text:p text:style-name="P"/></office:body></office:document-content>'), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const content = new OfficeXml(xml, storage, signal);
    await content.retain();
    const tabs = await retainOdtTabs(content, undefined, storage, signal);
    const paragraph = (await content.elements(0, content.count, ["p"], true).next()).value!;
    const stops = await tabs.stops(paragraph, 504, false, 0, 252);
    assert.deepEqual(stops[0], {position: 360, alignment: "right"});
    assert.ok(!stops.some(stop => stop.position === 96 || stop.position === 400));
    assert.deepEqual(await tabs.stops(paragraph), [{position: 360, alignment: "right"}, {position: 400, alignment: "center"}]);
    assert.deepEqual(await tabs.stops(paragraph, undefined, true), await tabs.stops(paragraph));
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const setting of ["spacingtrue-marginfalse", "spacingfalse-margintrue"]) {
  it(`leaves flag-on tab overflow outside later-stop rejection: ${setting}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-tab-right-boundary/odt-tab-right-boundary-clean-left-360-${setting}.odt`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      assert.equal((await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}})).exitCode, 0);
      const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
      // These cases have separate overflow semantics. Guard only against
      // incorrectly applying the false/false fallback at relative 96pt.
      assert.notEqual(glyphs[5]!.matrix[4] - glyphs[0]!.matrix[4], 96);
    } finally {await fs.destroy();}
  });
}
