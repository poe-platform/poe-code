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
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-min-row-height/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; heights: {val: string; hRule: string}[]}[];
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

// Unmodified ODT inputs and saved DOCX properties recorded with @matbee/libreoffice-converter 2.7.2.
// Minimum heights allow content to grow; all authored text must remain in the saved document.
for (const expected of reference.cases) it(`preserves ODT minimum row geometry (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-min-row-height/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const nodes = [...elements(await convert(input))];
  assert.equal(nodes.filter(n => n.localName === "tr").length, 2);
  assert.equal(nodes.filter(n => n.localName === "tc").length, 4);
  assert.deepEqual(nodes.filter(n => n.localName === "trHeight").map(n => ({val: attribute(n, "val"), hRule: attribute(n, "hRule")})), expected.heights);
  const words = nodes.filter(n => n.localName === "t").map(n => n.text).join(" ").split(" ").filter(Boolean);
  assert.equal(words.length, 18);
  assert.equal(nodes.filter(n => n.localName === "br").length, expected.id.includes("multiline") ? 4 : 0);
  const family = expected.id.startsWith("arial") ? "Arial" : expected.id.startsWith("times") ? "Times New Roman" : "Courier New";
  for (const run of nodes.filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
    const properties = run.children.find(n => n.localName === "rPr")!;
    assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), family);
    assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
    assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
  }
});
it("preserves minimum row heights through the file API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-min-row-height/arial-short-min72.odt", import.meta.url)));
  assert.deepEqual([...elements(await convert(input, true))].filter(n => n.localName === "trHeight").map(n => [attribute(n, "val"), attribute(n, "hRule")]), [["1440", "atLeast"], ["1440", "atLeast"]]);
});

function inheritedMinimum(child: string) {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles><style:style style:name="Parent" style:family="table-row"><style:table-row-properties style:min-row-height="72pt"/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="Child" style:family="table-row" style:parent-style-name="Parent"><style:table-row-properties ${child}/></style:style></office:automatic-styles><office:body><office:text><table:table><table:table-row table:style-name="Child"><table:table-cell><text:p>Alpha</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`)
  });
}
for (const [child, value, rule] of [
  ["", "1440", "atLeast"],
  ['style:min-row-height="36pt"', "720", "atLeast"],
  ['style:min-row-height="0pt"', "0", "atLeast"],
  ['style:row-height="36pt"', "720", "exact"]
]) it(`resolves inherited minimum heights with child properties: ${child || "none"}`, async () => {
  const document = await convert(inheritedMinimum(child!));
  assert.deepEqual([...elements(document)].filter(n => n.localName === "trHeight").map(n => [attribute(n, "val"), attribute(n, "hRule")]), [[value, rule]]);
});

for (const height of ["-1pt", "-0.001pt", "9007199254740991pt"])
it(`preserves input and prior output when a minimum height is invalid: ${height}`, async () => {
  const input = inheritedMinimum(`style:min-row-height="${height}"`);
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("Invalid ODT minimum row height"), diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
