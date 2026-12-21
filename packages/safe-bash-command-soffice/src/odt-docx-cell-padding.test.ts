import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
  } finally { await fs.destroy(); }
}
function margins(cell: XmlElement) {
  const properties = cell.children.find(n => n.localName === "tcPr")?.children.find(n => n.localName === "tcMar");
  return ["top", "right", "bottom", "left"].map(side => {
    const edge = properties?.children.find(n => n.localName === side);
    assert.ok(edge, `missing ${side} cell margin`);
    assert.equal(attribute(edge, "type"), "dxa");
    return Number(attribute(edge, "w"));
  });
}

// Exact inputs and twips recorded with @matbee/libreoffice-converter 2.7.2.
// Named common parents are ignored by Writer here; they are zero controls.
const cases = {zero: [0, 0, 0, 0], all6: [120, 120, 120, 120], top6: [120, 0, 0, 0], right6: [0, 120, 0, 0], bottom6: [0, 0, 120, 0], left6: [0, 0, 0, 120], asymmetric: [40, 80, 120, 160], half: [10, 10, 10, 10], right120: [0, 2400, 0, 0]};
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]]) {
  for (const scope of ["direct", "inherited"]) for (const [effect, padding] of Object.entries({...cases, ...(scope === "direct" ? {absent: [0, 0, 0, 0]} : {})})) {
    it(`retains cell padding and zero overrides (${font}, ${scope}, ${effect})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-cell-padding/${font}-${scope}-${effect}.odt`, import.meta.url)));
      const nodes = [...elements(await convert(input))], cells = nodes.filter(n => n.localName === "tc");
      const expected = scope === "direct" ? padding : cases.zero;
      assert.deepEqual(cells.map(margins), [expected, cases.zero, cases.zero, expected]);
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

it("preserves the wide right padding through the file API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-cell-padding/arial-direct-right120.odt", import.meta.url)));
  assert.deepEqual([...elements(await convert(input, true))].filter(n => n.localName === "tc").map(margins), [cases.right120, cases.zero, cases.zero, cases.right120]);
});

it("retains margins when cells have no text formatting or styles.xml", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Padded" style:family="table-cell"><style:table-cell-properties fo:padding="6pt" fo:padding-right="120pt"/></style:style><style:style style:name="Reset" style:family="table-cell"><style:table-cell-properties fo:padding="0pt"/></style:style></office:automatic-styles><office:body><office:text><table:table><table:table-row><table:table-cell table:style-name="Padded"><text:p>Padded</text:p></table:table-cell><table:table-cell table:style-name="Reset"><text:p>Reset</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>')});
  assert.deepEqual([...elements(await convert(input))].filter(n => n.localName === "tc").map(margins), [[120, 2400, 120, 120], cases.zero]);
});
