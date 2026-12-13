import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-body-page/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  for (const node of manifest.filter(node => node.localName === "file-entry")) {
    const path = attr(node, "full-path")!;
    if (path !== "/") assert.ok(parts.has(path), path);
  }
  for (const node of [...content, ...styles]) for (const attribute of ["style-name", "master-page-name", "page-layout-name"]) {
    const name = attr(node, attribute);
    if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
  }
  return {content, fields: content.filter(node => node.localName === "page-number"), paragraphs: content.filter(node => node.localName === "p").map(text).filter(Boolean)};
}

// Recorded LibreOffice WASM 2.7.2 exports PAGE as text:page-number selecting the current page.
for (const kind of ["page-simple", "page-complex", "literal-plain"])
for (const pages of kind === "literal-plain" ? [1] : [1, 2])
it(`preserves supplied ${kind} fields across ${pages} ODT pages`, async () => {
  const input = fixture(`${kind}-${pages}`), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const {content, fields, paragraphs} = inspect(files.get("/source.odt")!);
  assert.equal(fields.length, kind === "literal-plain" ? 0 : pages);
  assert.deepEqual(paragraphs, Array.from({length: pages}, (_, index) => `Sheet ${index + 1}: ${kind === "literal-plain" ? "99" : "1"} done`));
  for (const field of fields) {
    assert.equal(attr(field, "select-page"), "current");
    assert.equal(text(field), "1");
    const span = content.find(node => node.localName === "span" && node.children.includes(field))!;
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size"), "12pt");
  }
  assert.equal(content.filter(node => attr(node, "break-before") === "page").length, pages - 1);
});

for (const route of ["file", "command"] as const) it(`preserves live PAGE fields through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("page-complex-2");
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", encode("previous"));
    const args = ["--headless", "--convert-to", "odt:writer8", "--outdir", "/", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.equal(inspect(await readFuseFile(fs, "/source.odt")).fields.length, 2);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("keeps adjacent and uncached fields at their exact ranges across streamed Unicode text", async () => {
  const prefix = "é &amp; ".repeat(4000), suffix = " tail 99";
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const field = '<w:fldSimple w:instr="PAGE"><w:r><w:rPr><w:b/><w:i/><w:sz w:val="32"/></w:rPr><w:t>99</w:t></w:r></w:fldSimple>';
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run(prefix)}${field}${field}<w:fldSimple w:instr="PAGE"/>${run(suffix)}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content, fields, paragraphs} = inspect(files.get("/source.odt")!);
  assert.equal(fields.length, 3);
  assert.deepEqual(fields.map(text), ["1", "1", "1"]);
  assert.deepEqual(paragraphs, [prefix.replaceAll("&amp;", "&") + "111" + suffix]);
  for (const field of fields.slice(0, 2)) {
    const span = content.find(node => node.localName === "span" && node.children.includes(field))!;
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-weight"), "bold");
    assert.equal(attr(properties, "font-style"), "italic");
    assert.equal(attr(properties, "font-size"), "16pt");
  }
});
