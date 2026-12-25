import { encodePngImage, encodeJpegImage } from "@poe-code/image-ast";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, createStoredZipArchive, runSofficeCli } from "./index.js";
import reference from "./fixtures/odt-docx-picture-crop/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

for (const expected of reference.cases) it(`retains authored ODT picture cropping (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-crop/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const crop = nodes.find(node => node.localName === "srcRect");
    assert.deepEqual(crop ? Object.fromEntries(crop.attributes.map(a => [a.localName, a.value])) : null, expected.crop);
    for (const [name, value] of Object.entries(expected.extent)) {
      assert.equal(attribute(nodes.find(node => node.localName === "extent"), name), value);
      assert.equal(attribute(nodes.find(node => node.localName === "ext"), name), value);
    }
    assert.deepEqual(nodes.flatMap<{text: string} | {image: number}>(node => node.localName === "t" ? [{text: node.text}] : node.localName === "drawing" ? [{image: 0}] : []), [
      {text: "Alpha "}, {image: 0}, {text: " Gamma"}, {text: "Body marker"}
    ]);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const image = relationships.children.find(node => attribute(node, "Id") === attribute(nodes.find(node => node.localName === "blip"), "embed"));
    const sourceImages = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    assert.equal(sourceImages.length, 1);
    assert.deepEqual(parts.get(`word/${attribute(image, "Target")}`), sourceImages[0]![1]);
  } finally { await fs.destroy(); }
});

for (const [name, styles, automatic, expected] of [
  ["inherited named style", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties fo:clip="rect(0pt, 0pt, 0pt, 3pt)"/></style:style>', '<style:style style:name="Crop" style:family="graphic" style:parent-style-name="Base"/>', "16693"],
  ["default graphic style", '<style:default-style style:family="graphic"><style:graphic-properties fo:clip="rect(0pt 0pt 0pt 3pt)"/></style:default-style>', "", "16693"],
  ["explicit auto override", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties fo:clip="rect(0pt 0pt 0pt 3pt)"/></style:style>', '<style:style style:name="Crop" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties fo:clip="auto"/></style:style>', undefined],
  ["explicit zero override", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties fo:clip="rect(0pt 0pt 0pt 3pt)"/></style:style>', '<style:style style:name="Crop" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties fo:clip="rect(0pt 0pt 0pt 0pt)"/></style:style>', undefined],
  ["inert page-story automatic style", '</office:styles><office:automatic-styles><style:style style:name="Crop" style:family="graphic"><style:graphic-properties fo:clip="rect(0pt 0pt 0pt 3pt)"/></style:style></office:automatic-styles><office:styles>', "", undefined]
] as const) it(`resolves picture crop from ${name}`, async () => {
  const input = await readFile(new URL("./fixtures/odt-docx-picture-crop/odt-docx-picture-transforms-local-png-plain.odt", import.meta.url));
  const image = readZipArchiveEntries(input).get("Pictures/picture.png")!;
  const encode = (value: string) => new TextEncoder().encode(value);
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
  const odt = createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.text"),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text><text:p><draw:frame draw:style-name="Crop" text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="Pictures/image.png"/></draw:frame></text:p></office:text></office:body></office:document-content>`),
    "Pictures/image.png": image
  });
  const files = new Map([["/input.odt", odt]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/input.docx")!);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  assert.equal(attribute(nodes.find(node => node.localName === "srcRect"), "l"), expected);
});

for (const format of ["png", "jpeg"] as const) it(`uses natural ${format} resolution for signed cropping with bounded IO`, async () => {
  const bitmap = {format: "raw", width: 24, height: 12, space: "srgb", channels: 4, depth: "uchar", density: 144, hasAlpha: false, data: new Uint8Array(24 * 12 * 4).fill(255)} as const;
  const image = format === "png" ? encodePngImage(bitmap, {density: 144}) : encodeJpegImage(bitmap, {density: 144});
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:automatic-styles><style:style style:name="Crop" style:family="graphic"><style:graphic-properties fo:clip="rect(1.5pt 3pt 0pt -3pt)"/></style:style></office:automatic-styles><office:body><office:text><text:p><draw:frame draw:style-name="Crop" text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="Pictures/image"/></draw:frame></text:p></office:text></office:body></office:document-content>'),
    "Pictures/image": image
  });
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
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    const parts = readZipArchiveEntries(await readFuseFile(backing, "/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const crop = nodes.find(node => node.localName === "srcRect")!;
    assert.deepEqual(Object.fromEntries(crop.attributes.map(a => [a.localName, a.value])), {l: "-25059", t: "25000", r: "25059", b: "0"});
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual(parts.get(`word/media/image1.${format}`), image);
  } finally { await backing.destroy(); }
});
