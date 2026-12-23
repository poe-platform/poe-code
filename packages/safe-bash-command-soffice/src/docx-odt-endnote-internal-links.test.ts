import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-endnote-internal-links/endnote.docx", import.meta.url)));

// Compact document and endnote parts from the LibreOffice WASM 2.7.2 fixture.
// Target, label, note ownership and bookmark range match its recorded ODT.
for (const route of ["async", "file", "command"] as const) it(`retains an endnote bookmark link through the ${route} path`, async () => {
  const input = fixture.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input]]);
  await writeFuseFile(fs, "/source.docx", input);
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
  const parts = readZipArchiveEntries(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const note = nodes.find(node => node.localName === "note")!;
  assert.equal(attr(note, "note-class"), "endnote");
  assert.equal(text(note.children.find(node => node.localName === "note-citation")!), "1");
  assert.equal(text(note.children.find(node => node.localName === "note-body")!), " Note before Jump to target Note after");
  const links = nodes.filter(node => node.localName === "a");
  assert.deepEqual(links.map(link => [text(link), attr(link, "href")]), [["Jump to target", "#Destination"]]);
  assert.ok([...elements(note)].includes(links[0]!));
  const destination = nodes.find(node => node.localName === "p" && text(node) === "Destination text")!;
  assert.deepEqual([...elements(destination)].filter(node => node.localName.startsWith("bookmark")).map(node => [node.localName, attr(node, "name")]), [["bookmark-start", "Destination"], ["bookmark-end", "Destination"]]);
  assert.equal(destination.children[0]!.localName, "bookmark-start");
  assert.equal(destination.children.at(-1)!.localName, "bookmark-end");
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), fixture);
  assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/source.docx", "/source.odt"]);
});
