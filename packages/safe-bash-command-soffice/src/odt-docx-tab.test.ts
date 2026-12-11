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
  return readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
}
for (const route of ["command", "file"] as const) {
  it(`retains the supplied inline tab between Alpha and Beta (${route})`, async () => {
    const parts = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-tab.odt", import.meta.url))), route);
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    assert.deepEqual(nodes.filter(n => n.localName === "t" || n.localName === "tab").map(n => n.localName === "tab" ? "\t" : n.text), ["Alpha", "\t", "Beta"]);
  });
  it(`preserves consecutive, nested, leading and trailing tabs across paragraphs (${route})`, async () => {
    const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Alpha<text:tab/><text:span><text:tab/></text:span>Beta<text:tab/></text:p><text:p><text:tab/>Gamma<text:tab></text:tab>Delta</text:p><text:p><text:tab/></text:p></office:text></office:body></office:document-content>`)});
    const parts = await convert(source, route);
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    assert.deepEqual(nodes.filter(n => n.localName === "p").map(p => [...elements(p)].filter(n => n.localName === "t" || n.localName === "tab").map(n => n.localName === "tab" ? "\t" : n.text).join("")), ["Alpha\t\tBeta\t", "\tGamma\tDelta", "\t"]);
  });
}

const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
for (const [distance, twips] of [[undefined, "1134"], ["36pt", "720"], ["72pt", "1440"]] as const) {
  it(`exports the ${distance ?? "Writer default"} tab interval with explicit inherited stops`, async () => {
    const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"';
    const source = createStoredZipArchive({
      "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:body><office:text><text:p>Alpha<text:tab/><text:tab/>Beta</text:p><text:p text:style-name="Child">Alpha<text:tab/>Beta</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": new TextEncoder().encode(`<office:document-styles ${ns}><office:styles>${distance ? `<style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="${distance}"/></style:default-style>` : ""}<style:style style:name="Parent" style:family="paragraph"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position="90pt" style:type="right"/></style:tab-stops></style:paragraph-properties></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/></office:styles></office:document-styles>`)
    });
    const parts = await convert(source, "command");
    assert.ok(parts.has("word/settings.xml"), "DOCX must include document settings");
    const nodes = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name))))];
    assert.equal(attribute(nodes("word/settings.xml").find(n => n.localName === "defaultTabStop")!, "val"), twips);
    assert.ok(nodes("[Content_Types].xml").some(n => attribute(n, "PartName") === "/word/settings.xml" && attribute(n, "ContentType") === "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"));
    assert.ok(nodes("word/_rels/document.xml.rels").some(n => attribute(n, "Target") === "settings.xml" && attribute(n, "Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings"));
    const paragraphs = nodes("word/document.xml").filter(n => n.localName === "p");
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "r").flatMap(r => r.children).map(n => n.localName === "tab" ? "\t" : n.text).join("")), ["Alpha\t\tBeta", "Alpha\tBeta"]);
    assert.deepEqual([...elements(paragraphs[1]!)].filter(n => n.localName === "tab" && attribute(n, "pos")).map(n => [attribute(n, "pos"), attribute(n, "val")]), [["1800", "right"]]);
  });
}
