import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
async function convert(input: Uint8Array, expected: (string | undefined)[][]) {
  const fs = createMemoryFuseFileSystem();
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    assert.equal((await runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, stdout, stderr})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const paragraphs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(p => {
      const spacing = p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "spacing");
      return ["before", "after"].map(name => spacing?.attributes.find(a => a.localName === name)?.value);
    }), expected);
    assert.equal((await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, stdout, stderr})).exitCode, 0);
    const baselines = [...new Set(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY))];
    return baselines[0]! - baselines[1]!;
  } finally {await fs.destroy();}
}
it("preserves supplied ODT spacing in DOCX and adds 12pt to reopened paragraph advance", async () => {
  const advances: number[] = [];
  for (const [name, after] of [["zero", "0"], ["after12", "240"]] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-spacing-${name}.odt`, import.meta.url)));
    advances.push(await convert(input, [["0", after], ["0", after]]));
  }
  assert.ok(Math.abs(advances[1]! - advances[0]! - 12) < 0.002);
});
it("exports inherited spacing, explicit zero overrides, defaults and length units", async () => {
  const input = createStoredZipArchive({
    "styles.xml": encode('<office:document-styles><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-top="3pt" fo:margin-bottom="6pt"/></style:default-style><style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:margin-top="0.5in" fo:margin-bottom="1pc"/></style:style></office:styles></office:document-styles>'),
    "content.xml": encode('<office:document-content><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties fo:margin-bottom="0pt"/></style:style><style:style style:name="Metric" style:family="paragraph"><style:paragraph-properties fo:margin-top="2.54cm" fo:margin-bottom="25.4mm"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Child">A</text:p><text:p text:style-name="Child">B</text:p><text:h text:style-name="Metric">C</text:h><text:p>D</text:p></office:text></office:body></office:document-content>')
  });
  // The automatic child clones the document-default vertical margin pair.
  await convert(input, [["60", "0"], ["60", "0"], ["1440", "1440"], ["60", "120"]]);
});

it("keeps unspecified spacing absent instead of overriding DOCX defaults", async () => {
  await convert(createStoredZipArchive({"content.xml": encode('<office:document-content><office:body><office:text><text:p>A</text:p><text:p>B</text:p></office:text></office:body></office:document-content>')}), [[undefined, undefined], [undefined, undefined]]);
});
