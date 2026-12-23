import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.localName === name);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const encode = (value: string) => new TextEncoder().encode(value);
async function convert(parts: Record<string, string>) {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, encode(value)])));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    const output = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    return child(parseXml(new TextDecoder().decode(output.get("word/document.xml"))), "body")!.children.filter(node => node.localName === "p");
  } finally {await fs.destroy();}
}

// Matbee 2.7.2 / LibreOffice WASM 24.8.8 records, with exact unpacked ODT parts.
// Reference break families resolve through the Base paragraph style. In the
// leading 12/24/36pt diagnostics, restoring size alone still differs; restoring
// family too matches reference glyphs and whole pages at 72/144/288 DPI.
// Break size is independently owned: only its family is compared here.
const recorded: {parts: Record<string, string>; cases: {name: string; parts: Record<string, string>; paragraphs: {
  markFamily: string; markSize: number;
  runs: {text: string; breaks: number; family: string; size?: number; color?: string}[];
}[]}[]} = JSON.parse(await readFile(new URL("./fixtures/odt-docx-break-family.json", import.meta.url), "utf8"));
for (const sample of recorded.cases) it(`retains recorded DOCX hard-break families: ${sample.name}`, async () => {
  const paragraphs = await convert({...recorded.parts, ...sample.parts});
  assert.deepEqual(paragraphs.map(p => {
    const mark = child(child(p, "pPr"), "rPr");
    return {
      markFamily: attr(child(mark, "rFonts"), "ascii"),
      markSize: Number(attr(child(mark, "sz"), "val")) / 2,
      runs: p.children.filter(run => run.localName === "r").map(run => {
        const properties = child(run, "rPr"), fonts = child(properties, "rFonts");
        const text = run.children.filter(node => node.localName === "t").map(node => node.text).join("");
        assert.equal(attr(fonts, "hAnsi"), attr(fonts, "ascii"));
        return {text, breaks: run.children.filter(node => node.localName === "br").length,
          family: attr(fonts, "ascii"),
          ...(text ? {size: Number(attr(child(properties, "sz"), "val")) / 2, color: attr(child(properties, "color"), "val")} : {})};
      })
    };
  }), sample.paragraphs);
});

it("restores nested break families and escapes authored names independently of size", async () => {
  const paragraphs = await convert({
    "styles.xml": '<office:document-styles><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:default-style><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="Courier New"/></style:style></office:styles></office:document-styles>',
    "content.xml": '<office:document-content><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"/><style:style style:name="Inline" style:family="text"><style:text-properties fo:font-family="A&amp;B Font" fo:font-size="36pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Child"><text:line-break/><text:span text:style-name="Inline"><text:span><text:line-break/></text:span></text:span><text:line-break/>X</text:p><text:p><text:line-break/>Reset</text:p></office:text></office:body></office:document-content>'
  });
  assert.deepEqual(paragraphs.map(p => p.children.filter(run => child(run, "br")).map(run => attr(child(child(run, "rPr"), "rFonts"), "ascii"))), [
    ["Courier New", "A&B Font", "Courier New"], ["Arial"]
  ]);
  assert.deepEqual(paragraphs.map(p => Number(attr(child(child(child(p, "pPr"), "rPr"), "sz"), "val")) / 2), [12, 12]);
});
