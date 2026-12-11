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
async function convert(source: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem(), original = source.slice();
  await writeFuseFile(fs, "/input.odt", source);
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
  return [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml"))))];
}
for (const route of ["command", "file"] as const) {
  it(`retains the supplied inline tab between Alpha and Beta (${route})`, async () => {
    const nodes = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-tab.odt", import.meta.url))), route);
    assert.deepEqual(nodes.filter(n => n.localName === "t" || n.localName === "tab").map(n => n.localName === "tab" ? "\t" : n.text), ["Alpha", "\t", "Beta"]);
  });
  it(`preserves consecutive, nested, leading and trailing tabs across paragraphs (${route})`, async () => {
    const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Alpha<text:tab/><text:span><text:tab/></text:span>Beta<text:tab/></text:p><text:p><text:tab/>Gamma<text:tab></text:tab>Delta</text:p><text:p><text:tab/></text:p></office:text></office:body></office:document-content>`)});
    const nodes = await convert(source, route);
    assert.deepEqual(nodes.filter(n => n.localName === "p").map(p => [...elements(p)].filter(n => n.localName === "t" || n.localName === "tab").map(n => n.localName === "tab" ? "\t" : n.text).join("")), ["Alpha\t\tBeta\t", "\tGamma\tDelta", "\t"]);
  });
}
