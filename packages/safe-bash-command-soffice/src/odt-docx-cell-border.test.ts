import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function borders(cell: XmlElement) {
  const properties = cell.children.find(n => n.localName === "tcPr")?.children.find(n => n.localName === "tcBorders");
  return Object.fromEntries((properties?.children ?? []).map(edge => [edge.localName, Object.fromEntries(edge.attributes.map(a => [a.localName, a.value]))]));
}
async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
  } finally { await fs.destroy(); }
}

// Original ODT inputs and saved DOCX borders from @matbee/libreoffice-converter 2.7.2.
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-cell-border/reference.json", import.meta.url), "utf8")) as Record<string, Record<string, Record<string, string>>[]>;
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]]) {
  for (const effect of ["absent", "none", "all2", "top2", "right2", "bottom2", "left2", "half"]) {
    it(`retains solid cell borders and borderless neighbors (${font}, ${effect})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-cell-border/${font}-${effect}.odt`, import.meta.url)));
      const nodes = [...elements(await convert(input))], cells = nodes.filter(n => n.localName === "tc");
      assert.deepEqual(cells.map(borders), reference[effect]);
      assert.deepEqual(cells.map(cell => [...elements(cell)].filter(n => n.localName === "t").map(n => n.text).join("")), ["A1", "B1", "A2", "B2"].map(label => `${label} alpha beta gamma.`));
      assert.equal(nodes.filter(n => n.localName === "t").map(n => n.text).join(""), "Before" + ["A1", "B1", "A2", "B2"].map(label => `${label} alpha beta gamma.`).join("") + "After");
      for (const run of nodes.filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
        const properties = run.children.find(n => n.localName === "rPr")!.children;
        assert.equal(attribute(properties.find(n => n.localName === "rFonts")!, "ascii"), family);
        assert.equal(attribute(properties.find(n => n.localName === "sz")!, "val"), "36");
        assert.equal(attribute(properties.find(n => n.localName === "color")!, "val"), "3466A3");
      }
    });
  }
}

it("retains a solid border and a longhand reset without text styles through the file API", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Border" style:family="table-cell"><style:table-cell-properties fo:border="2pt solid #D12B34" fo:border-right="none" fo:padding="6pt"/></style:style></office:automatic-styles><office:body><office:text><table:table><table:table-row><table:table-cell table:style-name="Border"><text:p>Border</text:p></table:table-cell><table:table-cell><text:p>Plain</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>')});
  const cells = [...elements(await convert(input, true))].filter(n => n.localName === "tc");
  const expected = {val: "single", sz: "16", space: "0", color: "D12B34"};
  assert.deepEqual(cells.map(borders), [{top: expected, left: expected, bottom: expected}, {}]);
  const margins = cells[0]!.children.find(n => n.localName === "tcPr")!.children.find(n => n.localName === "tcMar")!;
  assert.deepEqual(margins.children.map(n => attribute(n, "w")), ["120", "120", "120", "120"]);
});
