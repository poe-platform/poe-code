import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import reference from "./fixtures/odt-docx-draw-shadow/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

for (const expected of reference.cases) it(`preserves editable ODT drawing-picture hard shadows (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-draw-shadow/${expected.file}`, import.meta.url)));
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
    const shadow = nodes.find(node => node.localName === "outerShdw");
    assert.deepEqual(shadow ? {
      attributes: Object.fromEntries(shadow.attributes.map(a => [a.localName, a.value])),
      color: attribute(shadow.children.find(node => node.localName === "srgbClr"), "val"),
      alpha: attribute([...elements(shadow)].find(node => node.localName === "alpha"), "val") ?? null
    } : null, expected.shadow);
    assert.equal(nodes.filter(node => node.localName === "effectLst").length, expected.shadow ? 1 : 0);
    if (expected.shadow) {
      const extent = nodes.find(node => node.localName === "effectExtent");
      assert.deepEqual(Object.fromEntries(extent!.attributes.map(a => [a.localName, a.value])), expected.effectExtent);
    }
    for (const name of ["extent", "ext"]) {
      assert.equal(attribute(nodes.find(node => node.localName === name), "cx"), "914400");
      assert.equal(attribute(nodes.find(node => node.localName === name), "cy"), "457200");
    }
    for (const name of ["distT", "distB", "distL", "distR"]) {
      assert.equal(attribute(nodes.find(node => node.localName === "inline"), name), "0");
    }
    assert.deepEqual(nodes.flatMap<{text: string} | {image: number}>(node => node.localName === "t" ? [{text: node.text}] : node.localName === "drawing" ? [{image: 0}] : []), [
      {text: "Alpha "}, {image: 0}, {text: " "}, {text: "Gamma"}, {text: "Body marker"}
    ]);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const image = relationships.children.find(node => attribute(node, "Id") === attribute(nodes.find(node => node.localName === "blip"), "embed"));
    const sourceImages = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    assert.equal(sourceImages.length, 1);
    assert.deepEqual(parts.get(`word/${attribute(image, "Target")}`), sourceImages[0]![1]);
  } finally { await fs.destroy(); }
});
