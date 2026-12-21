import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-export-right-margin/recorded.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function paragraphs(xml: Uint8Array) {
  return [...elements(parseXml(new TextDecoder().decode(xml)))].filter(n => n.localName === "p");
}
function margins(xml: Uint8Array) {
  return paragraphs(xml).map(p => p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "ind")?.attributes.find(a => a.localName === "right")?.value ?? "0");
}
async function rtfMargins(bytes: Uint8Array) {
  const margins: number[] = [];
  let right = 0;
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind !== "control") continue;
    if (token.name === "pard") right = 0;
    if (token.name === "ri") right = token.parameter!;
    if (token.name === "par") margins.push(right);
  }
  return margins;
}
async function convert(input: Uint8Array, format: string, source = "odt") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", format, `/input.${source}`], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

// Exact recorded WASM inputs: three fonts, direct/named/default inheritance,
// explicit zero between nonzero paragraphs, and visible negative-edge witnesses.
for (const {file, right} of recorded.body) for (const format of ["docx", "rtf"]) {
  it(`exports signed body right margins: ${file} -> ${format}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-export-right-margin/${file}`, import.meta.url)));
    const output = await convert(input, format);
    const expected = [right * 20, 0, right * 20];
    if (format === "docx") {
      const xml = readZipArchiveEntries(output).get("word/document.xml")!;
      assert.deepEqual(margins(xml), expected.map(String));
      const nodes = [...elements(parseXml(new TextDecoder().decode(xml)))];
      assert.equal(nodes.filter(n => n.localName === "br").length, 3);
      const font = file.includes("arial") ? "Arial" : file.includes("times") ? "Times New Roman" : "Courier New";
      assert.ok(nodes.filter(n => n.localName === "rFonts").every(n => n.attributes.some(a => a.localName === "ascii" && a.value === font)));
      assert.ok(nodes.filter(n => n.localName === "sz").every(n => n.attributes.some(a => a.localName === "val" && a.value === "36")));
      assert.ok(nodes.filter(n => n.localName === "color").every(n => n.attributes.some(a => a.localName === "val" && a.value === "3466A3")));
    } else assert.deepEqual(await rtfMargins(output), expected);
    // DOCX rereads honor the exported page geometry. RTF section margins are
    // checked as serialized controls: the separate RTF reader ignores *sxn margins.
    if (format === "docx" && file.startsWith("edge-")) {
      const pages = PdfDocument.load(await convert(output, "pdf", format)).extractPages();
      assert.equal(pages.length, 1);
      assert.equal(pages[0]!.blocks.flatMap(b => b.lines).length, right < 0 ? 7 : 9);
    }
  });
}

for (const {file, right, header, footer} of recorded.stories) {
  for (const format of ["pdf", "docx", "rtf"]) it(`retains signed header/footer right margins: ${file} -> ${format}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-export-right-margin/${file}`, import.meta.url)));
    const output = await convert(input, format);
    if (format === "docx") {
      const parts = readZipArchiveEntries(output);
      for (const kind of ["header", "footer"]) assert.deepEqual(margins(parts.get(`word/${kind}1.xml`)!), [String(right * 20)]);
    } else if (format === "rtf") {
      assert.deepEqual((await rtfMargins(output)).slice(0, 2), [right * 20, right * 20]);
    } else {
      const pages = PdfDocument.load(output).extractPages();
      assert.equal(pages.length, 3);
      for (const [page, content] of pages.entries()) {
        const lines = content.blocks.flatMap(block => block.lines);
        assert.ok(lines.some(line => line.text === `BODY ${page + 1}`));
        const stories = lines.filter(line => !line.text.startsWith("BODY"));
        assert.deepEqual(stories.map(line => line.text.trimEnd()), [...header, ...footer]);
        // The separately owned 0.1pt paint offset does not affect right wrapping.
        for (const line of stories) assert.ok(Math.abs(line.bbox[0] - 54.1) < 0.15);
      }
    }
  });
}
