import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";
import reference from "./fixtures/odt-docx-picture-outline/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

// Recorded WASM DOCX exports simplify double/per-side borders to one solid outline.
for (const expected of reference.cases) it(`preserves editable picture outlines with bounded IO (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-outline/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const original = input.slice(), backing = createMemoryFuseFileSystem();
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
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    const parts = readZipArchiveEntries(await readFuseFile(backing, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const blips = nodes.filter(node => node.localName === "blip");
    assert.equal(blips.length, 1);
    const shape = nodes.find(node => node.localName === "spPr")!;
    const outlines = shape.children.filter(node => node.localName === "ln");
    const describe = (node: XmlElement): unknown => ({tag: node.localName, attrs: Object.fromEntries(node.attributes.map(a => [a.localName, a.value])), children: node.children.map(describe)});
    assert.equal(outlines.length, expected.outline ? 1 : 0);
    assert.deepEqual(outlines[0] ? describe(outlines[0]) : null, expected.outline);
    for (const outline of outlines) for (const node of elements(outline)) assert.equal(node.namespace, "http://schemas.openxmlformats.org/drawingml/2006/main");
    for (const extent of ["extent", "ext"]) {
      const extents = nodes.filter(node => node.localName === extent);
      assert.equal(extents.length, 1);
      for (const [name, value] of Object.entries(expected.extent)) assert.equal(attribute(extents[0], name), value);
    }
    assert.equal(nodes.map(node => node.localName === "t" ? node.text : node.localName === "drawing" ? "\ufffc" : "").join(""), expected.order.map(part => part.text ?? "\ufffc").join(""));
    const inline = nodes.find(node => node.localName === "inline");
    for (const side of ["T", "B", "L", "R"]) assert.equal(attribute(inline, `dist${side}`), "0");
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const image = relationships.children.find(node => attribute(node, "Id") === attribute(blips[0], "embed"));
    assert.ok(attribute(image, "Type")?.endsWith("/image"));
    const sourceImages = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    assert.equal(sourceImages.length, 1);
    assert.deepEqual(parts.get(`word/${attribute(image, "Target")}`), sourceImages[0]![1]);
  } finally { await backing.destroy(); }
});

for (const [name, defaults, parent, child, expected] of [
  ["named parent", "", 'fo:border="1pt solid #ff0000"', "", ["12700", "FF0000"]],
  ["graphic default", 'fo:border="1pt solid #ff0000"', "", "", ["12700", "FF0000"]],
  ["explicit none", 'fo:border="1pt solid #ff0000"', "", 'fo:border="none"', undefined],
  ["child shorthand overriding parent edges", "", 'fo:border-top="1pt solid #ff0000"', 'fo:border="3pt solid #0000ff"', ["38100", "0000FF"]],
  ["top before left", "", 'fo:border-left="2pt solid #ff0000"', 'fo:border-top="3pt solid #0000ff"', ["38100", "0000FF"]],
  ["left after top is cleared", "", 'fo:border="1pt solid #ff0000"', 'fo:border-top="none" fo:border-left="2pt solid #0000ff"', ["25400", "0000FF"]],
  ["bottom before right", "", 'fo:border-right="1pt solid #ff0000"', 'fo:border-bottom="3pt solid #0000ff"', ["38100", "0000FF"]],
  ["right alone", "", "", 'fo:border-right="2pt solid #0000ff"', ["25400", "0000FF"]]
] as const) it(`resolves picture outline from ${name}`, async () => {
  const seed = await readFile(new URL("./fixtures/odt-docx-picture-outline/odt-picture-borders-png-baseline.odt", import.meta.url));
  const image = [...readZipArchiveEntries(seed)].find(([name]) => name.startsWith("Pictures/"))![1];
  const encode = (value: string) => new TextEncoder().encode(value);
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
  const input = createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.text"),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="graphic"><style:graphic-properties ${defaults}/></style:default-style><style:style style:name="Base" style:family="graphic"><style:graphic-properties ${parent}/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties ${child}/></style:style></office:automatic-styles><office:body><office:text><text:p><draw:frame draw:style-name="Picture" text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="Pictures/picture.png"/></draw:frame></text:p></office:text></office:body></office:document-content>`),
    "Pictures/picture.png": image
  });
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/input.docx")!);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  const line = nodes.find(node => node.localName === "ln");
  assert.deepEqual(line ? [attribute(line, "w"), attribute([...elements(line)].find(node => node.localName === "srgbClr"), "val")] : undefined, expected);
});
