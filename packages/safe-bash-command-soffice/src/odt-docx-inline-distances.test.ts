import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import reference from "./fixtures/odt-docx-inline-distances/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

// Recorded WASM DOCX semantics: PNG/JPEG × three fonts × picture-only/between-text,
// plus PNG/JPEG controls with explicit zero graphic margins in content.xml.
for (const expected of reference.cases) it(`retains zero inline picture distances (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-inline-distances/${expected.file}`, import.meta.url)));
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
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const drawings = nodes.filter(node => node.localName === "inline");
    assert.equal(drawings.length, 1);
    for (const [name, value] of Object.entries(expected.distances)) assert.equal(attribute(drawings[0], name), value, name);
    for (const [name, value] of Object.entries(expected.extent)) {
      assert.equal(attribute(drawings[0]!.children.find(node => node.localName === "extent"), name), value);
      assert.equal(attribute(nodes.find(node => node.localName === "ext"), name), value);
    }
    assert.deepEqual(nodes.flatMap<{text: string} | {image: number}>(node => node.localName === "t" ? [{text: node.text}] : node.localName === "drawing" ? [{image: 0}] : []), expected.order);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const image = relationships.children.find(node => attribute(node, "Id") === attribute(nodes.find(node => node.localName === "blip"), "embed"));
    const sourceImages = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    assert.equal(sourceImages.length, 1);
    assert.deepEqual(parts.get(`word/${attribute(image, "Target")}`), sourceImages[0]![1]);
    // Keep the following body paragraph's spacing and page origin intact.
    for (const paragraph of nodes.filter(node => node.localName === "pPr")) {
      const spacing = paragraph.children.find(node => node.localName === "spacing");
      assert.equal(attribute(spacing, "before"), "0");
      assert.equal(attribute(spacing, "after"), "0");
    }
    const margins = nodes.find(node => node.localName === "pgMar");
    assert.equal(attribute(margins, "left"), "1080");
    assert.equal(attribute(margins, "top"), "720");
  } finally { await fs.destroy(); }
});
