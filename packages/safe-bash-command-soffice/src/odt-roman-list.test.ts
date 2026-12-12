import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";

async function convert(input: Uint8Array, format = "pdf") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", format, "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally { await fs.destroy(); }
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM results: both labels at
// x=54.1pt, paragraph text at x=72.1pt; Roman IV./V., decimal 4./5.
for (const [format, expected] of [["roman", "IV.Alpha itemV.Beta item"], ["decimal", "4.Alpha item5.Beta item"]]) {
  it(`matches recorded WASM ${format} labels and indentation`, async () => {
    const source = new Uint8Array(await readFile(new URL(`./fixtures/odt-list-format-${format}.odt`, import.meta.url)));
    const glyphs = PdfDocument.load(await convert(source)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), expected);
    const second = glyphs.findIndex(g => g.baselineY !== glyphs[0]!.baselineY);
    for (const index of [0, second]) assert.ok(Math.abs(glyphs[index]!.matrix[4] - 54.1) < 0.2);
    for (const letter of ["A", "B"]) assert.ok(Math.abs(glyphs.find(g => g.unicode === letter)!.matrix[4] - 72.1) < 0.2);
  });
}

function document(start = 4) {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:automatic-styles><text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="I" style:num-prefix="(" style:num-suffix=")" text:start-value="${start}"/></text:list-style></office:automatic-styles><office:body><office:text><text:list text:style-name="L"><text:list-item><text:p>Alpha</text:p><text:p>Extra</text:p></text:list-item><text:list-item><text:p>Beta</text:p></text:list-item><text:list-item text:start-value="8"><text:p>Restart</text:p></text:list-item><text:list-item><text:p>Next</text:p></text:list-item><text:list-item><text:p>Ten</text:p></text:list-item></text:list></office:text></office:body></office:document-content>`)});
}

it("preserves prefixes, suffixes, restarts and subtractive transitions", async () => {
  const glyphs = PdfDocument.load(await convert(document())).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "(IV)AlphaExtra(V)Beta(VIII)Restart(IX)Next(X)Ten");
});

it("preserves Roman numbering in editable exports from the shared list parser", async () => {
  const parts = readZipArchiveEntries(await convert(document(), "docx"));
  assert.ok(parts.has("word/numbering.xml"));
  const xml = parseXml(new TextDecoder().decode(parts.get("word/numbering.xml")));
  const levels = xml.children.filter(n => n.localName === "abstractNum").flatMap(n => n.children.filter(c => c.localName === "lvl"));
  assert.equal(levels.length, 2);
  for (const level of levels) assert.equal(level.children.find(n => n.localName === "numFmt")?.attributes.find(a => a.localName === "val")?.value, "upperRoman");
  const rtf = new TextDecoder().decode(await convert(document(), "rtf"));
  assert.ok(rtf.includes("\\levelnfc1\\leveljc0\\levelstartat4"));
  assert.ok(rtf.includes("\\levelnfc1\\leveljc0\\levelstartat8"));
});

for (const mode of ["cancel", "output-limit", "huge-start"] as const) it(`preserves source and previous PDF on Roman list ${mode}`, async t => {
  const input = document(mode === "huge-start" ? Number.MAX_SAFE_INTEGER : 4);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", new TextEncoder().encode("previous"));
    if (mode === "cancel") {
      const attribute = OfficeXml.prototype.attribute;
      t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
        const result = await attribute.apply(this, args);
        if (args[1] === "num-format") controller.abort();
        return result;
      });
    }
    let diagnostic = "";
    const execution = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}
    });
    if (mode === "huge-start") {
      assert.equal((await execution).exitCode, 1);
      assert.ok(diagnostic.includes("Roman list number exceeds supported range"), diagnostic);
    } else {
      await assert.rejects(execution);
      if (mode === "cancel") assert.ok(controller.signal.aborted);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.pdf")), "previous");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally { await fs.destroy(); }
});
