import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";
import reference from "./fixtures/odt-docx-picture-layer/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

for (const expected of reference.cases) it(`retains the recorded DOCX picture layer (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-layer/${expected.file}`, import.meta.url)));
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
    assert.deepEqual(nodes.filter(node => node.localName.startsWith("wrap")).map(node => node.localName), ["wrapNone"]);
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

for (const [name, styles, automatic, expected] of [
  ["inherited background", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties style:wrap="run-through" style:run-through="background"/></style:style>', '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"/>', "1"],
  ["default background", '<style:default-style style:family="graphic"><style:graphic-properties style:wrap="run-through" style:run-through="background"/></style:default-style>', "", "1"],
  ["foreground override", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties style:wrap="run-through" style:run-through="background"/></style:style>', '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties style:run-through="foreground"/></style:style>', "0"],
  ["wrap override", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties style:wrap="run-through" style:run-through="background"/></style:style>', '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties style:wrap="parallel"/></style:style>', "0"],
  ["inert page-story style", '</office:styles><office:automatic-styles><style:style style:name="Picture" style:family="graphic"><style:graphic-properties style:wrap="run-through" style:run-through="background"/></style:style></office:automatic-styles><office:styles>', "", "0"],
  ["unrelated paragraph style", "", '<style:style style:name="Picture" style:family="paragraph"><style:graphic-properties style:wrap="run-through" style:run-through="background"/></style:style>', "0"]
] as const) it(`resolves picture layer from ${name}`, async () => {
  const source = await readFile(new URL("./fixtures/odt-docx-page-picture/png-page.odt", import.meta.url));
  const image = [...readZipArchiveEntries(source)].find(([name]) => name.startsWith("Pictures/"))![1];
  const encode = (value: string) => new TextEncoder().encode(value);
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text><text:p>Before<draw:frame draw:style-name="Picture" text:anchor-type="page" svg:x="72pt" svg:y="72pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="image.png"/></draw:frame>After</text:p></office:text></office:body></office:document-content>`),
    "image.png": image
  });
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/input.docx")!);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  assert.equal(attribute(nodes.find(node => node.localName === "anchor"), "behindDoc"), expected);
});
