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
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    return [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  } finally { await fs.destroy(); }
}
function formatting(run: XmlElement) {
  const properties = run.children.find(node => node.localName === "rPr")?.children;
  const value = (property: string, attribute = "val") => properties?.find(node => node.localName === property)?.attributes.find(attr => attr.localName === attribute)?.value;
  assert.equal(value("rFonts", "ascii"), value("rFonts", "hAnsi"));
  return {
    family: value("rFonts", "ascii"), size: value("sz"), color: value("color"),
    bold: properties?.some(node => node.localName === "b") ?? false,
    italic: properties?.some(node => node.localName === "i") && value("i") !== "0" || false
  };
}
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const document = (body: string) => createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:automatic-styles>
  <style:style style:name="Body" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="24pt" fo:font-weight="bold" fo:font-style="italic" fo:color="#A01020"/></style:style>
  <style:style style:name="Nested" style:family="text"><style:text-properties fo:font-family="Times New Roman" fo:font-size="12pt" fo:font-weight="normal" fo:font-style="normal" fo:color="#000000"/></style:style>
  </office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});

for (const route of ["command", "file"] as const) {
  for (const [fixture, family, size] of [["odt-spaces.odt", "Arial", "22"], ["odt-docx-spaces-arial24.odt", "Arial", "48"], ["odt-docx-spaces-times12.odt", "Times New Roman", "24"]]) {
    it(`preserves counted-space font and size in ${fixture} (${route})`, async () => {
      const nodes = await convert(new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url))), route);
      assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "Alpha   Beta");
      for (const run of nodes.filter(node => node.localName === "r")) assert.deepEqual(formatting(run), {family, size, color: undefined, bold: false, italic: false});
    });
  }
  it(`keeps formatting when the only paragraph content is a long counted space (${route})`, async () => {
    const nodes = await convert(document('<text:p text:style-name="Body"><text:s text:c="32769"/></text:p>'), route);
    assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), " ".repeat(32769));
    for (const run of nodes.filter(node => node.localName === "r")) assert.deepEqual(formatting(run), {family: "Arial", size: "48", color: "A01020", bold: true, italic: true});
  });
  it(`restores counted-space formatting at nested span and paragraph boundaries (${route})`, async () => {
    const nodes = await convert(document('<text:p text:style-name="Body"><text:s/>A<text:span text:style-name="Nested"><text:s text:c="2"/><text:span><text:s/></text:span>B<text:s></text:s></text:span><text:s text:c="3"/>C<text:tab/><text:line-break/><text:s/></text:p><text:p><text:s/>D</text:p><text:p text:style-name="Body"><text:s text:c="2"/></text:p>'), route);
    const outer = {family: "Arial", size: "48", color: "A01020", bold: true, italic: true};
    const nested = {family: "Times New Roman", size: "24", color: "000000", bold: false, italic: false};
    const plain = {family: undefined, size: undefined, color: undefined, bold: false, italic: false};
    const actual = nodes.filter(node => node.localName === "r").flatMap(run => run.children.filter(node => node.localName === "t").flatMap(node => Array.from(node.text, character => [character, formatting(run)])));
    const expected = [[" A", outer], ["   B ", nested], ["   C ", outer], [" D", plain], ["  ", outer]] as const;
    assert.deepEqual(actual, expected.flatMap(([text, format]) => Array.from(text, character => [character, format])));
    assert.equal(nodes.filter(node => node.localName === "tab").length, 1);
    assert.equal(nodes.filter(node => node.localName === "br").length, 1);
  });
}
