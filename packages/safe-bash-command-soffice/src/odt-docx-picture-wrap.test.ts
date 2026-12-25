import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";
import reference from "./fixtures/odt-docx-picture-wrap/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

for (const expected of reference.cases) it(`retains the recorded DOCX picture wrapping (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-wrap/${expected.file}`, import.meta.url)));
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
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(backing, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const anchors = nodes.filter(node => node.localName === "anchor");
    assert.equal(anchors.length, 1);
    assert.equal(attribute(anchors[0], "behindDoc"), expected.behindDoc);
    for (const [name, value] of Object.entries(expected.distances)) assert.equal(attribute(anchors[0], name), value);
    assert.deepEqual(nodes.filter(node => node.localName.startsWith("wrap")).map(node => node.localName), [expected.wrap]);
    assert.equal(attribute(nodes.find(node => node.localName === expected.wrap), "wrapText"), expected.wrapText ?? undefined);
    assert.deepEqual(nodes.filter(node => node.localName === "posOffset").map(node => node.text), expected.position);
    for (const extent of ["extent", "ext"]) {
      const node = nodes.find(node => node.localName === extent);
      for (const [name, value] of Object.entries(expected.extent)) assert.equal(attribute(node, name), value);
    }
    assert.equal(nodes.map(node => node.localName === "t" ? node.text : node.localName === "drawing" ? "\ufffc" : "").join(""), expected.order.join(""));
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const image = relationships.children.find(node => attribute(node, "Id") === attribute(nodes.find(node => node.localName === "blip"), "embed"));
    assert.ok(attribute(image, "Type")?.endsWith("/image"));
    const sourceImages = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    assert.equal(sourceImages.length, 1);
    assert.deepEqual(parts.get(`word/${attribute(image, "Target")}`), sourceImages[0]![1]);
  } finally { await backing.destroy(); }
});

for (const mode of ["none", "parallel", "left", "right", "dynamic"] as const)
for (const [name, styles, automatic, anchor, wrap, distances] of [
  ["inherited wrap and distances", `<style:style style:name="Base" style:family="graphic"><style:graphic-properties style:wrap="${mode}" fo:margin="6pt"/></style:style>`, `<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties fo:margin-top="0pt" fo:margin-bottom="3pt"/></style:style>`, "page", mode === "none" ? "wrapTopAndBottom" : "wrapSquare", ["76200", "0", "76200", "38100"]],
  ["default graphic wrap", `<style:default-style style:family="graphic"><style:graphic-properties style:wrap="${mode}" fo:margin="6pt"/></style:default-style>`, "", "page", mode === "none" ? "wrapTopAndBottom" : "wrapSquare", ["76200", "76200", "76200", "76200"]],
  ["explicit wrap override", `<style:style style:name="Base" style:family="graphic"><style:graphic-properties style:wrap="${mode}" fo:margin="6pt"/></style:style>`, `<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties style:wrap="run-through"/></style:style>`, "page", "wrapNone", ["0", "0", "0", "0"]],
  ["inline picture", "", `<style:style style:name="Picture" style:family="graphic"><style:graphic-properties style:wrap="${mode}" fo:margin="6pt"/></style:style>`, "as-char", undefined, ["0", "0", "0", "0"]]
] as const) it(`resolves ${mode} wrapping for ${name}`, async () => {
  const source = await readFile(new URL("./fixtures/odt-docx-page-picture/png-page.odt", import.meta.url));
  const image = [...readZipArchiveEntries(source)].find(([name]) => name.startsWith("Pictures/"))![1];
  const encode = (value: string) => new TextEncoder().encode(value);
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text><text:p>Before<draw:frame draw:style-name="Picture" text:anchor-type="${anchor}" svg:x="72pt" svg:y="72pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="image.png"/></draw:frame>After</text:p></office:text></office:body></office:document-content>`),
    "image.png": image
  });
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/input.docx")!);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  const drawing = nodes.find(node => node.localName === (anchor === "as-char" ? "inline" : "anchor"));
  assert.ok(drawing);
  assert.deepEqual(nodes.filter(node => node.localName.startsWith("wrap")).map(node => node.localName), wrap ? [wrap] : []);
  assert.equal(attribute(nodes.find(node => node.localName === "wrapSquare"), "wrapText"), wrap === "wrapSquare" ? mode === "parallel" ? "bothSides" : mode === "dynamic" ? "largest" : mode : undefined);
  assert.deepEqual(["distL", "distT", "distR", "distB"].map(name => attribute(drawing, name)), distances);
});
