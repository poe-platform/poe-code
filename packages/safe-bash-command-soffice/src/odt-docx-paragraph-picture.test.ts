import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import reference from "./fixtures/odt-docx-paragraph-picture/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

for (const expected of reference.cases) it(`preserves editable paragraph picture placement (${expected.name})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-paragraph-picture/${expected.name}.odt`, import.meta.url)));
  assert.equal(hash(input), expected.sha256);
  const fs = createMemoryFuseFileSystem();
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
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    assert.equal(nodes.filter(node => node.localName === "inline").length, 0);
    const anchors = nodes.filter(node => node.localName === "anchor");
    assert.equal(anchors.length, 1);
    const anchor = anchors[0]!;
    for (const [name, value] of Object.entries(expected.anchor)) assert.equal(attribute(anchor, name), value, name);
    assert.equal(anchor.children.filter(node => node.localName === "wrapNone").length, 1);
    for (const [name, position] of [["positionH", expected.horizontal], ["positionV", expected.vertical]] as const) {
      const node = anchor.children.find(node => node.localName === name)!;
      assert.equal(attribute(node, "relativeFrom"), position.relativeFrom);
      assert.equal(node.children.find(child => child.localName === "posOffset")?.text, position.offset);
    }
    for (const name of ["extent", "ext"]) {
      const extent = nodes.find(node => node.localName === name);
      for (const [dimension, value] of Object.entries(expected.extent)) assert.equal(attribute(extent, dimension), value);
    }
    const paragraphs = nodes.filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(paragraph => [...elements(paragraph)].filter(node => node.localName === "t").map(node => node.text).join("")), expected.paragraphs);
    assert.deepEqual(paragraphs.flatMap((paragraph, index) => [...elements(paragraph)].includes(anchor) ? [index] : []), [expected.paragraph]);
    const pageBreaks = paragraphs.map(paragraph => [...elements(paragraph)].some(node => node.localName === "pageBreakBefore"));
    assert.deepEqual(pageBreaks, [false, false, true]);
    assert.equal(1 + pageBreaks.filter(Boolean).length, expected.pages);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const relationship = relationships.children.find(node => attribute(node, "Id") === attribute(nodes.find(node => node.localName === "blip"), "embed"));
    const media = parts.get(`word/${attribute(relationship, "Target")}`)!;
    assert.equal(hash(media), expected.mediaSHA256);
    const sourceImages = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    assert.equal(sourceImages.length, 1);
    assert.deepEqual(media, sourceImages[0]![1]);
  } finally { await fs.destroy(); }
});
