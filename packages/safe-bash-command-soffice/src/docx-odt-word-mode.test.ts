import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const modes = ["text-underline-mode", "text-overline-mode", "text-line-through-mode"];

// Recorded Writer WASM 2.7.2 semantics: words authors CharWordMode; single
// changes only underline kind. All three ODT mode attributes share that property.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const source of ["parent", "child", "direct", "child-same", "direct-same"])
for (const [childKind, directKind] of [["", ""], ["single", ""], ["", "single"], ["double", ""], ["", "double"]])
it(`retains independent named word mode (${font}, ${source}, ${childKind || "inherited"}, ${directKind || "inherited"})`, async () => {
  const parentWords = source === "parent" || source.endsWith("-same"), childWords = source.startsWith("child"), directWords = source.startsWith("direct");
  const input = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="character" w:styleId="Parent"><w:name w:val="Parent"/><w:rPr><w:u w:val="${parentWords ? "words" : "single"}"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Parent"/>${childWords || childKind ? `<w:rPr><w:u w:val="${childWords ? "words" : childKind}"/></w:rPr>` : ""}</w:style></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rStyle w:val="Child"/><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/>${directWords || directKind ? `<w:u w:val="${directWords ? "words" : directKind}"/>` : ""}</w:rPr><w:t>AV V A AV</w:t></w:r></w:p></w:body></w:document>`)
  });
  const original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const output = files.get("/source.odt")!;
  const parts = readZipArchiveEntries(output);
  const common = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml"))))];
  const content = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true}))];
  const parent = common.find(node => attr(node, "display-name") === "Parent")!;
  const child = common.find(node => attr(node, "display-name") === "Child")!;
  assert.equal(attr(child, "parent-style-name"), attr(parent, "name"));
  const properties = (style: XmlElement) => style.children.find(node => node.localName === "text-properties");
  const value = (style: XmlElement, name: string) => properties(style) && attr(properties(style)!, name);
  const automatic = content.filter(node => node.localName === "style" && attr(node, "family") === "text");
  assert.ok(automatic.length);
  for (const name of modes) {
    assert.equal(value(parent, name), parentWords ? "skip-white-space" : undefined);
    assert.equal(value(child, name), childWords ? "skip-white-space" : undefined);
    for (const run of automatic) assert.equal(value(run, name), directWords ? "skip-white-space" : undefined);
    // Editing the owning common style must reach runs, while direct words wins.
    for (const run of automatic) {
      const resolve = (editedParent: string | undefined, editedChild: string | undefined) => value(run, name) ?? editedChild ?? editedParent;
      assert.equal(resolve(value(parent, name), value(child, name)), "skip-white-space");
      assert.equal(resolve("continuous", value(child, name)), directWords || childWords ? "skip-white-space" : "continuous");
      assert.equal(resolve(value(parent, name), "continuous"), directWords ? "skip-white-space" : "continuous");
    }
  }
  if (directKind || directWords) for (const run of automatic) assert.equal(value(run, "text-underline-type"), !directWords && directKind === "double" ? "double" : "single");
  assert.equal(text(content.find(node => node.localName === "body")!), "AV V A AV");
  if (font !== "Arial" || directKind !== "single") return;
  for (const route of ["file", "command"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", encode("previous output"));
    const args = ["--convert-to", "odt", "/source.docx"], stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const converted = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(converted.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), output);
  }
});
