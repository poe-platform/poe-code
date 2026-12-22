import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {gunzipSync} from "node:zlib";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = (node: XmlElement) => [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join("");
// Original ODT inputs and effective DOCX run properties recorded from
// @matbee/libreoffice-converter 2.7.2 WASM. No reference tool runs in this test.
const recorded = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/odt-docx-hyperlink-colors.json.gz", import.meta.url))).toString()) as {
  cases: {name: string; input: string; target: string | null; paragraphs: string[];
    parts: {part: string; runs: {text: string; color: string; font: string; size: string}[]}[]}[];
};

async function convert(input: Uint8Array, command = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = command ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io}) :
      await runSofficeFileCli(args, {filesystem: fs, ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
  } finally {await fs.destroy();}
}

function inspect(parts: Map<string, Uint8Array>, reference: typeof recorded.cases[number]) {
  assert.deepEqual([...elements(parseXml(decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p").map(text), reference.paragraphs);
  for (const expected of reference.parts) {
    const nodes = [...elements(parseXml(decode(parts.get(expected.part))))];
    const runs = nodes.filter(node => node.localName === "r").flatMap(run => {
      const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
      const value = (name: string, attribute: string) => {
        const node = properties.find(node => node.localName === name);
        return node && attr(node, attribute);
      };
      return [...text(run)].map(text => ({text, color: value("color", "val"), font: value("rFonts", "ascii"), size: value("sz", "val")}));
    });
    assert.deepEqual(runs, expected.runs.flatMap(run => [...run.text].map(text => ({...run, text}))));
    const links = nodes.filter(node => node.localName === "hyperlink");
    assert.equal(links.length, reference.target ? 1 : 0);
    if (reference.target) {
      const relationships = parseXml(decode(parts.get(expected.part.replace("word/", "word/_rels/") + ".rels")));
      const relationship = relationships.children.find(node => attr(node, "Id") === attr(links[0]!, "id"));
      assert.ok(relationship);
      assert.equal(attr(relationship, "Target"), reference.target);
      assert.equal(attr(relationship, "TargetMode"), "External");
      assert.equal(text(links[0]!), "Beta");
    }
  }
}

for (const reference of recorded.cases) it(`preserves recorded ODT hyperlink colors: ${reference.name}`, async () => {
  inspect(await convert(new Uint8Array(Buffer.from(reference.input, "base64"))), reference);
});

it("preserves hyperlink glyph colors through the command", async () => {
  const reference = recorded.cases.find(item => item.name === "odt-docx-body-link-color-red")!;
  inspect(await convert(new Uint8Array(Buffer.from(reference.input, "base64")), true), reference);
});
