import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-cell-valign/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; font: string; alignments: (string | null)[]}[];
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
const alignments = (nodes: XmlElement[]) => nodes.filter(n => n.localName === "tc").map(cell =>
  attribute(cell.children.find(n => n.localName === "tcPr")?.children.find(n => n.localName === "vAlign"), "val") ?? null);

// Original inputs and saved DOCX cell properties recorded with @matbee/libreoffice-converter 2.7.2.
// Tall neighboring cells establish natural height; no row height should be synthesized.
for (const expected of reference.cases) it(`preserves ODT cell vertical alignment (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-cell-valign/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const nodes = [...elements(await convert(input))];
  assert.deepEqual(alignments(nodes), expected.alignments);
  assert.equal(nodes.filter(n => n.localName === "tr").length, 2);
  assert.equal(nodes.filter(n => n.localName === "trHeight").length, 0);
  assert.equal(nodes.filter(n => n.localName === "br").length, 4);
  const words = nodes.filter(n => n.localName === "t").map(n => n.text).join(" ").split(" ").filter(Boolean);
  assert.deepEqual(words, ["Before", "A1", "alpha", "beta", "gamma.", "B1", "alpha", "beta", "gamma.", "A2", "alpha", "beta", "gamma.", "B2", "alpha", "beta", "gamma.", "After"]);
  for (const run of nodes.filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
    const properties = run.children.find(n => n.localName === "rPr")!;
    assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), expected.font);
    assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
    assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
  }
});
it("preserves vertical alignment through the file API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-cell-valign/arial-middle.odt", import.meta.url)));
  assert.deepEqual(alignments([...elements(await convert(input, true))]), ["center", null, null, "center"]);
});
