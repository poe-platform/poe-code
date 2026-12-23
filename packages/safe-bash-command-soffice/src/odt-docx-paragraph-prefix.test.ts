import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/odt-docx-paragraph-prefix/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-paragraph-prefix/${name}.odt`, import.meta.url)));
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const paragraphs = (document: XmlElement) => document.children.find(node => node.localName === "body")!.children.filter(node => node.localName === "p");
const text = (node: XmlElement) => [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join("");

async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
  } finally {await fs.destroy();}
}

for (const expected of reference.cases) it(`matches recorded WASM DOCX paragraph boundaries and formatting: ${expected.name}`, async () => {
  const input = await fixture(expected.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSha256);
  const document = await convert(input);
  assert.deepEqual(paragraphs(document).map(text), expected.paragraphs);
  for (const run of [...elements(document)].filter(node => node.localName === "r")) {
    const properties = run.children.find(node => node.localName === "rPr")!;
    for (const [name, attribute, value] of [["rFonts", "ascii", expected.font], ["sz", "val", expected.size], ["color", "val", expected.color]])
      assert.equal(properties.children.find(node => node.localName === name)?.attributes.find(node => node.localName === attribute)?.value, value);
  }
});

it("keeps the file API paragraph boundaries for mixed prefixes", async () => {
  assert.deepEqual(paragraphs(await convert(await fixture("paragraphs2-first"), true)).map(text), ["Alpha", "Beta"]);
});

const textNamespace = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
it("resolves default and long local prefixes, empty paragraphs, and rebound paragraph namespaces", async () => {
  const prefix = "a_paragraph_namespace_prefix_longer_than_the_lexical_name_limit";
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="${textNamespace}"><office:body><office:text><p xmlns="${textNamespace}">Alpha</p><${prefix}:p xmlns:${prefix}="${textNamespace}">Beta</${prefix}:p><p xmlns="${textNamespace}"/><text:p xmlns:text="urn:foreign">Foreign</text:p><text:p>Gamma</text:p></office:text></office:body></office:document-content>`)});
  assert.deepEqual(paragraphs(await convert(input)).map(text), ["Alpha", "Beta", "", "Gamma"]);
});

for (const mode of ["output-limit", "cancel"] as const) it(`preserves aliased paragraph input and prior output on ${mode}`, async () => {
  const input = await fixture("paragraphs3-all"), previous = encode("previous DOCX");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel paragraph conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
