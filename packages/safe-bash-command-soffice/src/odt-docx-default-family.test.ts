import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";
import recorded from "./fixtures/odt-docx-default-family.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.localName === name);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-default-size.zip", import.meta.url))));
async function convert(source: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    return parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
  } finally {await fs.destroy();}
}

for (const sample of recorded.cases) it(`retains recorded ordinary Western DOCX family: ${sample.name}`, async () => {
  const source = inputs.get(sample.name + ".odt")!;
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSha256);
  const body = child(await convert(source), "body")!;
  const paragraphs = body.children.filter(n => n.localName === "p");
  assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), sample.paragraphs.map(p => p.text));
  for (const [index, paragraph] of paragraphs.entries()) {
    const expected = sample.paragraphs[index]!;
    const properties = [child(child(paragraph, "pPr"), "rPr"), ...paragraph.children.filter(n => n.localName === "r").map(n => child(n, "rPr"))];
    for (const property of properties) {
      const fonts = child(property, "rFonts");
      assert.equal(attr(fonts, "ascii"), expected.family);
      assert.equal(attr(fonts, "hAnsi"), expected.family);
      assert.equal(attr(fonts, "eastAsia"), undefined);
      assert.equal(attr(fonts, "cs"), undefined);
      if ("size" in expected) assert.equal(Number(attr(child(property, "sz"), "val")) / 2, expected.size);
    }
  }
});

it("restores the ordinary family after inline overrides without leaking into lists, headings or cells", async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
  const source = createStoredZipArchive({"content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Arial" style:family="text"><style:text-properties fo:font-family="Arial"/></style:style><text:list-style style:name="List"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style></office:automatic-styles><office:body><office:text><text:p>Aé&amp;<text:span text:style-name="Arial">B</text:span>C</text:p><text:list text:style-name="List"><text:list-item><text:p>List</text:p></text:list-item></text:list><text:list><text:list-item><text:p>Unstyled list</text:p></text:list-item></text:list><table:table><table:table-row><table:table-cell><text:p>Cell</text:p></table:table-cell></table:table-row></table:table><text:h text:outline-level="1">Heading</text:h><text:p>Last</text:p></office:text></office:body></office:document-content>`)});
  const root = await convert(source);
  const runs = [...elements(root)].filter(n => n.localName === "r" && child(n, "t"));
  assert.deepEqual(runs.map(run => [child(run, "t")!.text, attr(child(child(run, "rPr"), "rFonts"), "ascii")]), [
    ["Aé&", "Liberation Serif"], ["B", "Arial"], ["C", "Liberation Serif"], ["List", undefined], ["Unstyled list", undefined], ["Cell", undefined], ["Heading", "Liberation Sans"], ["Last", "Liberation Serif"]
  ]);
});
