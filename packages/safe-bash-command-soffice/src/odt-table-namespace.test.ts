import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const text = (node: XmlElement) => [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join("");

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
  } finally { await fs.destroy(); }
}

it("preserves alternate-prefix ODT tables exactly like their canonical control", async () => {
  let canonical: XmlElement | undefined;
  for (const name of ["canonical", "alternate"]) {
    const document = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-table-namespace/${name}.odt`, import.meta.url))));
    const body = document.children.find(node => node.localName === "body")!;
    assert.deepEqual(body.children.map(node => node.localName), ["p", "tbl", "p", "sectPr"], name);
    const table = body.children[1]!;
    // Recorded saved DOCX from @matbee/libreoffice-converter 2.7.2:
    // one table, two rows, two cells per row, between Before and After.
    assert.deepEqual(table.children.filter(node => node.localName === "tr").map(row => row.children.filter(node => node.localName === "tc").map(text)), [["Alpha", "Beta"], ["Gamma", "Delta"]]);
    assert.deepEqual(body.children.filter(node => node.localName === "p").map(text), ["Before", "After"]);
    for (const run of [...elements(document)].filter(node => node.localName === "r")) {
      const properties = run.children.find(node => node.localName === "rPr")!;
      for (const [name, attribute, value] of [["rFonts", "ascii", "Arial"], ["sz", "val", "36"], ["color", "val", "3466A3"]])
        assert.equal(properties.children.find(node => node.localName === name)?.attributes.find(node => node.localName === attribute)?.value, value);
    }
    canonical ??= document;
    assert.deepEqual(document, canonical);
  }
});

const tableNamespace = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
for (const prefix of ["", "a_very_long_table_namespace_prefix"]) it(`resolves locally declared table namespaces (${prefix || "default"})`, async () => {
  const tag = prefix ? `${prefix}:` : "";
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Before</text:p><${tag}table xmlns${prefix ? `:${prefix}` : ""}="${tableNamespace}"><${tag}table-row><${tag}table-cell><text:p>Inside</text:p></${tag}table-cell></${tag}table-row></${tag}table><text:p>After</text:p></office:text></office:body></office:document-content>`)});
  const document = await convert(input);
  assert.equal([...elements(document)].filter(node => node.localName === "tbl").length, 1);
  assert.deepEqual([...elements(document)].filter(node => node.localName === "tc").map(text), ["Inside"]);
  assert.equal(text(document), "BeforeInsideAfter");
});

it("honors local namespace rebinding and restores the containing table namespace", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="${tableNamespace}"><office:body><office:text><table:table><table:table-row xmlns:table="urn:foreign"><table:table-cell><text:p>Foreign</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Inside</text:p></table:table-cell></table:table-row></table:table><text:p>After</text:p></office:text></office:body></office:document-content>`)});
  const document = await convert(input);
  assert.deepEqual([...elements(document)].filter(node => node.localName === "tc").map(text), ["Inside"]);
  assert.equal(text(document), "InsideAfter");
});

for (const failure of ["output", "cancel"] as const) it(`keeps alternate-prefix input and prior output intact on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-table-namespace/alternate.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel table conversion");
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
