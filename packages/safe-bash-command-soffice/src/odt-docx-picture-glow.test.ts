import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import reference from "./fixtures/odt-docx-picture-glow/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

for (const expected of reference.cases) it(`preserves editable ODT picture glow (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-glow/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const original = input.slice(), backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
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
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    const parts = readZipArchiveEntries(await readFuseFile(backing, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const glow = nodes.find(node => node.localName === "glow");
    assert.deepEqual(glow ? {
      radius: attribute(glow, "rad"),
      color: attribute(glow.children.find(node => node.localName === "srgbClr"), "val"),
      alpha: attribute([...elements(glow)].find(node => node.localName === "alpha"), "val") ?? null
    } : null, expected.glow);
    const effects = nodes.filter(node => node.localName === "effectLst");
    assert.ok(effects.length <= 1);
    // Soft edges have separate ownership; emitted effects must retain reference order.
    const order = effects.flatMap(node => node.children.map(child => child.localName));
    assert.deepEqual(order, expected.effectOrder.filter(name => order.includes(name)));
    if (expected.glow) assert.equal(order[0], "glow");
    const effectExtent = nodes.find(node => node.localName === "effectExtent");
    for (const side of ["l", "t", "r", "b"]) assert.equal(attribute(effectExtent, side) ?? "0", "0");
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
