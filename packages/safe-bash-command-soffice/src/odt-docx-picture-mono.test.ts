import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";
import reference from "./fixtures/odt-docx-picture-mono/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.localName, attribute.value]));

for (const expected of reference.cases) it(`preserves editable picture mode and original media (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-mono/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) { assert.ok(args[3] <= 16384); return backing.read(...args); },
    async write(...args: Parameters<NonNullable<typeof backing.write>>) { assert.ok(args[3].length <= 16384); return backing.write!(...args); }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(backing, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const blips = nodes.filter(node => node.localName === "blip");
    assert.equal(blips.length, 1);
    assert.deepEqual(blips[0]!.children.map(node => ({tag: node.localName, attrs: attributes(node)})), expected.effects);
    for (const name of ["extent", "ext"]) assert.deepEqual(attributes(nodes.find(node => node.localName === name)!), expected.extent);
    assert.equal(nodes.filter(node => node.localName === "t" || node.localName === "drawing").map(node => node.localName === "drawing" ? "[picture]" : node.text).join(""), "Alpha [picture] GammaBody marker");
    const images = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    const media = [...parts].filter(([name]) => name.startsWith("word/media/"));
    assert.equal(images.length, 1);
    assert.equal(media.length, 1);
    assert.deepEqual(media[0]![1], images[0]![1]);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const image = relationships.children.find(node => attributes(node).Id === attributes(blips[0]!).embed);
    assert.equal(`word/${attributes(image!).Target}`, media[0]![0]);
  } finally {await backing.destroy();}
});

for (const [name, styles, automatic, mono] of [
  ["named parent", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:style>', '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"/>', true],
  ["graphic default", '<style:default-style style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:default-style>', "", true],
  ["standard override", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:style>', '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties draw:color-mode="standard"/></style:style>', false],
  ["unrelated paragraph style", '<style:style style:name="Picture" style:family="paragraph"><style:graphic-properties draw:color-mode="mono"/></style:style>', "", false],
  ["page-story automatic style", '</office:styles><office:automatic-styles><style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:style></office:automatic-styles><office:styles>', "", false],
  ["crop independent of inherited mode", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:style>', '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties fo:clip="rect(0pt 0pt 0pt 3pt)"/></style:style>', true]
] as const) it(`resolves monochrome picture mode from ${name}`, async () => {
  const input = await readFile(new URL("./fixtures/odt-docx-picture-mono/png-standard.odt", import.meta.url));
  const image = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("Pictures/"))![1];
  const encode = (value: string) => new TextEncoder().encode(value);
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
  const odt = createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.text"),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text><text:p><draw:frame draw:style-name="Picture" text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="Pictures/image.png"/></draw:frame></text:p></office:text></office:body></office:document-content>`),
    "Pictures/image.png": image
  });
  const files = new Map([["/input.odt", odt]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/input.docx")!);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  assert.deepEqual(nodes.find(node => node.localName === "blip")!.children.map(node => ({tag: node.localName, attrs: attributes(node)})), mono ? [{tag: "biLevel", attrs: {thresh: "50000"}}] : []);
  if (name === "crop independent of inherited mode") assert.equal(attributes(nodes.find(node => node.localName === "srcRect")!).l, "16693");
});
