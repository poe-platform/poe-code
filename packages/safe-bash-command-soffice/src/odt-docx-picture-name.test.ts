import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import reference from "./fixtures/odt-docx-picture-name/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

// Recorded WASM exports: PNG/JPEG × plain/name/title/description/all/escaped.
// Unnamed controls retain generated names; title and description are separate properties.
for (const expected of reference.cases) it(`preserves authored picture names (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-name/${expected.file}`, import.meta.url)));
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
    for (const property of ["docPr", "cNvPr"]) {
      const properties = nodes.filter(node => node.localName === property);
      assert.equal(properties.length, 1);
      assert.equal(attribute(properties[0], "name"), expected.name ?? "Image 1", property);
      assert.equal(attribute(properties[0], "id"), "1");
    }
    for (const extent of ["extent", "ext"]) {
      const extents = nodes.filter(node => node.localName === extent);
      assert.equal(extents.length, 1);
      for (const [name, value] of Object.entries(expected.extent)) assert.equal(attribute(extents[0], name), value);
    }
    assert.deepEqual(nodes.flatMap<{text: string} | {image: number}>(node => node.localName === "t" ? [{text: node.text}] : node.localName === "drawing" ? [{image: 0}] : []), expected.order);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const images = relationships.children.filter(node => attribute(node, "Type")?.endsWith("/image"));
    assert.equal(images.length, 1);
    assert.equal(attribute(images[0], "Id"), attribute(nodes.find(node => node.localName === "blip"), "embed"));
    const sourceImages = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    assert.equal(sourceImages.length, 1);
    assert.deepEqual(parts.get(`word/${attribute(images[0], "Target")}`), sourceImages[0]![1]);
  } finally { await fs.destroy(); }
});
