import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-note-internal-links/footnote.docx", import.meta.url)));

// Target, label and note ownership recorded from LibreOffice WASM 2.7.2.
for (const route of ["async", "file", "command"] as const) it(`retains a footnote bookmark link through the ${route} path`, async () => {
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
  assert.equal(attr(note, "note-class"), "footnote");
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

for (const kind of ["footnote", "endnote"]) it(`streams an escaped ${kind} fragment and preserves authored link styles and boundaries`, async () => {
  const target = "目é".repeat(5000) + '&"<>', escaped = target.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const parts = new Map([
    ["word/document.xml", encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:p><w:bookmarkStart w:id="1" w:name="${escaped}"/><w:r><w:t>Target</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p></w:body></w:document>`)],
    ["word/_rels/document.xml.rels", encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`)],
    [`word/${kind}s.xml`, encode(`<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t>Before</w:t></w:r><w:hyperlink w:anchor="${escaped}"><w:r><w:rPr><w:b/><w:color w:val="123456"/><w:u w:val="none"/></w:rPr><w:t xml:space="preserve">Jump </w:t></w:r><w:r><w:rPr><w:i/><w:u w:val="double"/></w:rPr><w:t>there</w:t></w:r></w:hyperlink><w:hyperlink w:anchor="Destination"/><w:r><w:t>After</w:t></w:r></w:p></w:${kind}></w:${kind}s>`)]
  ]);
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  const note = nodes.find(node => node.localName === "note-body")!;
  assert.equal(text(note), "BeforeJump thereAfter");
  const links = [...elements(note)].filter(node => node.localName === "a");
  assert.deepEqual(links.map(link => [text(link), attr(link, "href")]), [["Jump ", "#" + target], ["there", "#" + target]]);
  const properties = links.flatMap(link => link.children).map(span => nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!.children[0]!);
  assert.equal(attr(properties[0]!, "font-weight"), "bold");
  assert.equal(attr(properties[0]!, "color"), "#123456");
  assert.equal(attr(properties[0]!, "text-underline-style") ?? "none", "none");
  assert.equal(attr(properties[1]!, "font-style"), "italic");
  assert.equal(attr(properties[1]!, "text-underline-type"), "double");
});
