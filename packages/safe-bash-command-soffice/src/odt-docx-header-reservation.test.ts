import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';

function document(font: string, properties = "", top = 54, header = '<text:p text:style-name="Base">Header marker</text:p>', size = 18, defaults = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p text:style-name="Base">Body marker</text:p><text:p text:style-name="Base">Next paragraph</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${font}" fo:font-size="${size}pt"/><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="normal"/></style:style></office:styles><office:automatic-styles>${defaults}<style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="54pt" fo:margin-right="54pt" fo:margin-top="${top}pt" fo:margin-bottom="54pt"/><style:header-style><style:header-footer-properties ${properties}/></style:header-style></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page">${header ? `<style:header>${header}</style:header>` : ""}</style:master-page></office:master-styles></office:document-styles>`)
  });
}

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

async function convert(input: Uint8Array, route: "command" | "file" = "command", failure = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    if (failure) await writeFuseFile(fs, "/input.docx", encode("Existing output"));
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, failure ? 1 : 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    const output = await readFuseFile(fs, "/input.docx");
    if (failure) {
      assert.equal(new TextDecoder().decode(output), "Existing output");
      return;
    }
    const parts = readZipArchiveEntries(output);
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    assert.deepEqual(nodes.filter(node => node.localName === "t").map(node => node.text), ["Body marker", "Next paragraph"]);
    const margins = nodes.find(node => node.localName === "pgMar")!;
    const value = (name: string) => Number(margins.attributes.find(attribute => attribute.localName === name)!.value);
    assert.deepEqual([value("left"), value("right"), value("bottom")], [1080, 1080, 1080]);
    return value("top");
  } finally { await fs.destroy(); }
}

it("measures multiple header lines beyond the minimum through the file API", async () => {
  assert.equal(await convert(document("Arial", 'fo:min-height="24pt" fo:margin-bottom="12pt"', 54,
    '<text:p text:style-name="Base">One<text:line-break/>Two<text:line-break/>Three</text:p>'), "file"), 2562);
});

it("measures font size independently of the enabled-header default minimum", async () => {
  assert.equal(await convert(document("Arial", 'fo:min-height="0pt"', 54, undefined, 9)), 1287);
  assert.equal(await convert(document("Arial", "", 54, undefined, 9)), 1363);
  assert.equal(await convert(document("Arial", 'fo:min-height="0pt"', 54, undefined, 36)), 1908);
});

it("inherits the selected header minimum and gap", async () => {
  const defaults = '<style:default-page-layout><style:header-style><style:header-footer-properties fo:min-height="24pt" fo:margin-bottom="12pt"/></style:header-style></style:default-page-layout><style:page-layout style:name="Wrong"><style:header-style><style:header-footer-properties fo:min-height="300pt" fo:margin-bottom="200pt"/></style:header-style></style:page-layout>';
  assert.equal(await convert(document("Arial", "", 54, undefined, 18, defaults)), 1734);
});

it("keeps editable headers containing characters outside the bundled PDF fonts", async () => {
  assert.equal(await convert(document("Arial", 'fo:min-height="48pt"', 54,
    '<text:p text:style-name="Base">Header 🙂</text:p>')), 2040);
});

it("rejects invalid header gaps without replacing output or leaking scratch files", async () => {
  await convert(document("Arial", 'fo:margin-bottom="-1pt"'), "command", true);
});
