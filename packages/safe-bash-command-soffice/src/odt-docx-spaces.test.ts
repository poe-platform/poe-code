import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const document = (body: string) => createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});

async function convert(source: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", source);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "--outdir", "/", "/input.odt"]), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  return [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml"))))];
}

for (const [body, expected] of [
  ['Alpha<text:s text:c="3"/>Beta', "Alpha   Beta"],
  ['<text:s/>Alpha<text:s text:c="2"/>', " Alpha  "],
  ['<text:s/><text:s text:c="3"/>', "    "],
  ['A<text:span><text:s text:c="32769"/></text:span>B', "A" + " ".repeat(32769) + "B"],
] as const) it(`retains DOCX authored spaces: ${body}`, async () => {
  for (const paragraph of [`<text:p>${body}</text:p>`, `<text:h>${body}</text:h>`, `<table:table><table:table-row><table:table-cell><text:p>${body}</text:p></table:table-cell></table:table-row></table:table>`]) {
    const text = (await convert(document(paragraph))).filter(node => node.localName === "t");
    assert.equal(text.map(node => node.text).join(""), expected);
    assert.ok(text.every(node => node.attributes.some(a => a.name === "xml:space" && a.value === "preserve")));
  }
});

it("retains DOCX spaces from the supplied reproduction", async () => {
  const nodes = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-spaces.odt", import.meta.url))));
  assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "Alpha   Beta");
});

for (const mode of ["quota", "cancel", "invalid", "output"] as const) it(`preserves files when DOCX space expansion hits ${mode}`, async t => {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 2 * 1024 * 1024});
  const source = document(`<text:p>A<text:s text:c="${mode === "invalid" ? "99999999999999999999999" : mode === "output" ? "3" : "1000000000"}"/>B</text:p>`);
  const previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  await writeFuseFile(fs, "/input.odt", source);
  await writeFuseFile(fs, "/input.docx", previous);
  const write = PagedStorage.prototype.write;
  let chunks = 0;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 16384 && bytes.every(byte => byte === 32)) {
      chunks++;
      if (mode === "cancel") controller.abort(new Error("stop spaces"));
    }
    return write.call(this, position, bytes);
  });
  let diagnostic = "";
  const operation = createSofficeCommand({limits: mode === "output" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "--outdir", "/", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
  if (mode === "cancel" || mode === "output") await assert.rejects(async () => operation, mode === "cancel" ? /stop spaces/ : /Output byte limit/);
  else {
    assert.notEqual((await operation).exitCode, 0);
    assert.match(diagnostic, mode === "invalid" ? /Invalid ODT space count/ : /quota|ENOSPC/i);
  }
  if (mode === "quota" || mode === "cancel") assert.ok(chunks > 0);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});
