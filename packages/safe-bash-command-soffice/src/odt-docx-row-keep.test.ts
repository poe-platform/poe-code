import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-row-keep/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; font: string; cantSplit: (string | null)[]}[];
};
async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.docx"]);
    return parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml")));
  } finally { await fs.destroy(); }
}

// Unmodified inputs and row properties recorded with @matbee/libreoffice-converter 2.7.2.
// On saved-DOCX reread, only the always case keeps all twelve lines and Side on page two.
for (const expected of reference.cases) it(`preserves table-row pagination (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-row-keep/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const nodes = [...elements(await convert(input))];
  const rows = nodes.filter(n => n.localName === "tr");
  assert.deepEqual(rows.map(row => {
    const properties = row.children.filter(n => n.localName === "trPr");
    assert.ok(properties.length <= 1);
    return attribute(properties[0]?.children.find(n => n.localName === "cantSplit"), "val") ?? null;
  }), expected.cantSplit);
  assert.deepEqual(rows.map(row => row.children.filter(n => n.localName === "tc").map(cell => {
    assert.equal(cell.children.filter(n => n.localName === "p").length, 1);
    return [...elements(cell)].filter(n => n.localName === "t").map(n => n.text).join("");
  })), [[Array.from({length: 12}, (_, i) => `Line${String(i + 1).padStart(2, "0")}`).join(""), "Side"], ["TailLeft", "TailRight"]]);
  assert.equal(nodes.filter(n => n.localName === "br").length, 11);
  assert.deepEqual(nodes.filter(n => n.localName === "t").map(n => n.text), ["DocStart", ...Array.from({length: 24}, (_, i) => `Fill${String(i + 1).padStart(2, "0")}`), ...Array.from({length: 12}, (_, i) => `Line${String(i + 1).padStart(2, "0")}`), "Side", "TailLeft", "TailRight", "DocEnd"]);
  for (const run of nodes.filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
    const properties = run.children.find(n => n.localName === "rPr")!;
    assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), expected.font);
    assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
    assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
  }
  const page = nodes.find(n => n.localName === "pgSz");
  assert.equal(attribute(page, "w"), "12240"); assert.equal(attribute(page, "h"), "15840");
  const margins = nodes.find(n => n.localName === "pgMar");
  for (const edge of ["top", "bottom", "left", "right"]) assert.equal(attribute(margins, edge), "1080");
});

it("resolves inherited row keep-together, lets auto override it, and retains row heights through the file API", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "styles.xml": encode('<office:document-styles><office:styles><style:style style:name="Parent" style:family="table-row"><style:table-row-properties fo:keep-together="always" style:row-height="36pt"/></style:style></office:styles></office:document-styles>'),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="Inherited" style:family="table-row" style:parent-style-name="Parent"/><style:style style:name="Auto" style:family="table-row" style:parent-style-name="Parent"><style:table-row-properties fo:keep-together="auto"/></style:style></office:automatic-styles><office:body><office:text><table:table>${["Inherited", "Auto", ""].map(style => `<table:table-row table:style-name="${style}"><table:table-cell><text:p>Row</text:p></table:table-cell></table:table-row>`).join("")}</table:table></office:text></office:body></office:document-content>`)
  });
  const rows = [...elements(await convert(input, true))].filter(n => n.localName === "tr");
  assert.deepEqual(rows.map(row => [...elements(row)].filter(n => n.localName === "cantSplit").map(n => attribute(n, "val"))), [["true"], [], []]);
  assert.deepEqual(rows.map(row => [...elements(row)].filter(n => n.localName === "trHeight").map(n => [attribute(n, "val"), attribute(n, "hRule")])), [[["720", "exact"]], [["720", "exact"]], []]);
  assert.deepEqual(rows.map(row => row.children.filter(n => n.localName === "trPr").length), [1, 1, 0]);
});
