import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const target = "https://example.com/report", query = 'https://example.com/é?a=1&b=&amp;"#results';
const encode = (text: string) => new TextEncoder().encode(text);
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
async function convert(source: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem(), original = source.slice();
  await writeFuseFile(fs, "/input.odt", source);
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
  const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
  const document = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
  const relationships = parts.get("word/_rels/document.xml.rels");
  const rels = relationships ? parseXml(new TextDecoder().decode(relationships)).children : [];
  function runs(node: XmlElement, uri?: string): {text: string; uri: string | undefined}[] {
    if (node.localName === "hyperlink" && attribute(node, "id")) {
      const rel = rels.find(rel => attribute(rel, "Id") === attribute(node, "id"));
      assert.ok(rel);
      assert.equal(attribute(rel, "TargetMode"), "External");
      assert.equal(attribute(rel, "Type"), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink");
      uri = attribute(rel, "Target");
    }
    return node.localName === "t" ? [{text: node.text, uri}] : node.children.flatMap(child => runs(child, uri));
  }
  return {runs: runs(document), document};
}
for (const route of ["command", "file"] as const) {
  it(`preserves the supplied external link and its exact text range (${route})`, async () => {
    const {runs} = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-external-link.odt", import.meta.url))), route);
    assert.deepEqual(runs, [{text: "Before ", uri: undefined}, {text: "Read report", uri: target}, {text: " after.", uri: undefined}]);
  });
  it(`preserves multiple escaped destinations and nested styled text without fetching (${route})`, async t => {
    const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not fetch links"); });
    const uri = query.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    const source = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text><text:p>Before <text:a xlink:href="${target}">Read <text:span>report</text:span></text:a> between <text:a xlink:href="${uri}">R&amp;D</text:a> after.<text:a xlink:href="${target}"/><text:a>Missing</text:a><text:a xlink:href="">Blank</text:a><text:a xlink:href="&#35;local">Internal</text:a></text:p></office:text></office:body></office:document-content>`)});
    const {runs, document} = await convert(source, route);
    assert.deepEqual(runs, [["Before ", undefined], ["Read ", target], ["report", target], [" between ", undefined], ["R&D", query], [" after.", undefined], ["Missing", undefined], ["Blank", undefined], ["Internal", undefined]].map(([text, uri]) => ({text, uri})));
    const links = [...elements(document)].filter(e => e.localName === "hyperlink");
    assert.equal(links.length, 3);
    assert.equal(attribute(links[2]!, "anchor"), "local");
    assert.equal(fetch.mock.callCount(), 0);
  });
}

const longUri = "https://example.com/" + "é".repeat(17000) + "?a=&amp;";
const longDocument = () => createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text><text:p><text:a xlink:href="${longUri.replaceAll("&", "&amp;")}">Long</text:a> after</text:p></office:text></office:body></office:document-content>`)});
it("streams long UTF-8 destinations without truncation or repeated entity decoding", async () => {
  assert.deepEqual((await convert(longDocument(), "file")).runs, [{text: "Long", uri: longUri}, {text: " after", uri: undefined}]);
});
for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and existing DOCX on link ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel link conversion");
  const source = longDocument(), previous = encode("previous output");
  await writeFuseFile(fs, "/input.odt", source);
  await writeFuseFile(fs, "/input.docx", previous);
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
    inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});
