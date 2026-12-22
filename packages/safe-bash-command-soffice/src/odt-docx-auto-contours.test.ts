import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-auto-contours/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-auto-contours/inputs.zip", import.meta.url))));

for (const expected of reference.cases) it(`matches recorded automatic picture contours and manual/disabled controls (${expected.file})`, async () => {
  const input = inputs.get(expected.file)!;
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) { assert.ok(args[3] <= 16384); return backing.read(...args); },
    async write(...args: Parameters<NonNullable<typeof backing.write>>) { assert.ok(args[3].length <= 16384); return backing.write!(...args); }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(backing, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    assert.equal(nodes.filter(node => node.localName === "anchor").length, 1);
    assert.deepEqual(nodes.filter(node => node.localName === "posOffset").map(node => node.text), expected.position);
    for (const extent of ["extent", "ext"])
      for (const [name, value] of Object.entries(expected.extent)) assert.equal(attribute(nodes.find(node => node.localName === extent), name), value);
    for (const [tag, attributes] of Object.entries(expected.page))
      for (const [name, value] of Object.entries(attributes)) assert.equal(attribute(nodes.find(node => node.localName === tag), name), value);
    const kerning = nodes.filter(node => node.localName === "kern");
    assert.ok(kerning.length > 0, "retains explicit Writer kerning for saved-DOCX layout");
    assert.ok(kerning.every(node => attribute(node, "val") === "0"));
    const polygon = nodes.find(node => node.localName === "wrapPolygon");
    assert.equal(attribute(polygon, "edited"), expected.edited ?? undefined);
    assert.deepEqual(polygon?.children.map(node => ({x: attribute(node, "x"), y: attribute(node, "y")})) ?? [], expected.points);
    if (polygon) assert.deepEqual(polygon.children.map(node => node.localName), expected.points.map((_, i) => i ? "lineTo" : "start"));
    const wrap = nodes.filter(node => node.localName.startsWith("wrap") && node.localName !== "wrapPolygon");
    assert.deepEqual(wrap.map(node => node.localName), [expected.wrap]);
    assert.equal(attribute(wrap[0], "wrapText"), expected.wrapText ?? undefined);
    assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), expected.text);
    const sourceImage = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const image = relationships.children.find(node => attribute(node, "Id") === attribute(nodes.find(node => node.localName === "blip"), "embed"));
    assert.deepEqual(parts.get(`word/${attribute(image, "Target")}`), sourceImage);
  } finally { await backing.destroy(); }
});
