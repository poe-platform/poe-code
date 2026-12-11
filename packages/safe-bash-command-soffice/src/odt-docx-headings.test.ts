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
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
for (const route of ["command", "file"] as const) for (const fixture of [true, false]) {
  it(`preserves ODT heading ranks independently of typography (${route}, fixture=${fixture})`, async () => {
    const source = fixture ? new Uint8Array(await readFile(new URL("./fixtures/odt-heading-levels.odt", import.meta.url))) : createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Small" style:family="paragraph"><style:text-properties fo:font-size="11pt" fo:font-weight="normal"/></style:style></office:automatic-styles><office:body><office:text><text:h text:outline-level="1" text:style-name="Small">Top</text:h><text:p>Body</text:p><text:h text:outline-level="4" text:style-name="Small">Fourth</text:h><text:p>After</text:p><text:h text:outline-level="9">Ninth</text:h><text:h>Default</text:h></office:text></office:body></office:document-content>`)});
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.odt", source);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml"))))];
    const paragraphs = nodes.filter(n => n.localName === "p");
    assert.deepEqual(paragraphs.map(p => [...elements(p)].find(n => n.localName === "outlineLvl")).map(n => n && attribute(n, "val")), fixture ? ["0", "1", "2"] : ["0", undefined, "3", undefined, "8", "0"]);
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), fixture ? ["Top heading", "Second heading", "Third heading"] : ["Top", "Body", "Fourth", "After", "Ninth", "Default"]);
    assert.equal(nodes.some(n => n.localName === "pStyle"), false);
    if (fixture) for (const [index, paragraph] of paragraphs.entries()) {
      const nodes = [...elements(paragraph)];
      assert.equal(attribute(nodes.find(n => n.localName === "rFonts")!, "ascii"), "Liberation Sans");
      assert.equal(attribute(nodes.find(n => n.localName === "sz")!, "val"), ["36", "32", "28"][index]);
      assert.ok(nodes.some(n => n.localName === "b"));
      assert.ok(nodes.some(n => n.localName === "keepNext"));
      const spacing = nodes.find(n => n.localName === "spacing")!;
      assert.equal(attribute(spacing, "before"), ["240", "200", "140"][index]);
      assert.equal(attribute(spacing, "after"), "120");
    }
    if (!fixture) for (const index of [0, 2]) {
      const runs = [...elements(paragraphs[index]!)];
      assert.equal(attribute(runs.find(n => n.localName === "sz")!, "val"), "22");
      assert.equal(runs.some(n => n.localName === "b"), false);
    }
  });
}

for (const inherited of [false, true]) {
  it(`keeps authored heading formatting (inherited=${inherited})`, async () => {
    const source = inherited ? createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Parent" style:family="paragraph"><style:paragraph-properties fo:margin-top="2pt" fo:margin-bottom="4pt"/><style:text-properties fo:font-family="Arial" fo:font-size="11pt" fo:font-weight="normal" fo:color="#ff0000"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/></office:automatic-styles><office:body><office:text><text:h text:outline-level="1" text:style-name="Child">Top heading</text:h><text:h text:outline-level="2" text:style-name="Child">Second heading</text:h><text:h text:outline-level="3" text:style-name="Child">Third heading</text:h></office:text></office:body></office:document-content>`)}) : new Uint8Array(await readFile(new URL("./fixtures/odt-docx-heading-explicit-style.odt", import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.odt", source);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const paragraphs = [...elements(document)].filter(n => n.localName === "p");
    assert.equal(paragraphs.length, 3);
    for (const [index, paragraph] of paragraphs.entries()) {
      const nodes = [...elements(paragraph)];
      assert.equal(attribute(nodes.find(n => n.localName === "outlineLvl")!, "val"), String(index));
      assert.equal(attribute(nodes.find(n => n.localName === "rFonts")!, "ascii"), "Arial");
      assert.equal(attribute(nodes.find(n => n.localName === "sz")!, "val"), "22");
      assert.equal(attribute(nodes.find(n => n.localName === "color")!, "val"), "FF0000");
      assert.equal(nodes.some(n => n.localName === "b" || n.localName === "keepNext"), false);
      if (inherited) {
        const spacing = nodes.find(n => n.localName === "spacing")!;
        assert.equal(attribute(spacing, "before"), "40");
        assert.equal(attribute(spacing, "after"), "80");
      }
    }
  });
}
