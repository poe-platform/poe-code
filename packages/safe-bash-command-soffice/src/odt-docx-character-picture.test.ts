import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import reference from "./fixtures/odt-docx-character-picture/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

for (const expected of reference.cases) it(`retains editable character-relative DOCX pictures (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-character-picture/${expected.file}`, import.meta.url)));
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
    const paragraphs = nodes.filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
    const pageBreaks = nodes.filter(node => node.localName === "pageBreakBefore");
    assert.equal(pageBreaks.length, 1, "retain the authored second page");
    assert.ok([...elements(paragraphs[2]!)].includes(pageBreaks[0]!));
    const drawings = nodes.filter(node => node.localName === "drawing");
    assert.equal(drawings.length, 1);
    const drawing = drawings[0]!, paragraph = [...elements(paragraphs[expected.picture.paragraph]!)];
    assert.ok(paragraph.includes(drawing), "retain the owning paragraph and page");
    assert.equal(paragraph.slice(0, paragraph.indexOf(drawing)).filter(n => n.localName === "t").map(n => n.text).join(""), expected.textBeforePicture);
    const holder = drawing.children[0]!;
    assert.equal(holder.localName, expected.picture.holder);
    for (const [name, value] of Object.entries(expected.picture.attrs)) assert.equal(attribute(holder, name), value, name);
    const children = [...elements(holder)];
    for (const extent of ["extent", "ext"]) {
      const node = children.find(n => n.localName === extent);
      for (const [name, value] of Object.entries(expected.picture.extent)) assert.equal(attribute(node, name), value, extent);
    }
    assert.deepEqual(children.filter(n => ["positionH", "positionV"].includes(n.localName)).map(n => ({
      relativeFrom: attribute(n, "relativeFrom"), offset: n.children[0]?.text
    })), expected.position);
    const simple = children.find(n => n.localName === "simplePos");
    assert.equal(attribute(simple, "x"), "0");
    assert.equal(attribute(simple, "y"), "0");
    assert.deepEqual(children.filter(n => n.localName.startsWith("wrap")).map(n => n.localName), ["wrapNone"]);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const images = relationships.children.filter(node => attribute(node, "Type")?.endsWith("/image"));
    assert.equal(images.length, 1);
    assert.equal(attribute(images[0], "Id"), attribute(children.find(n => n.localName === "blip"), "embed"));
    const media = parts.get(`word/${attribute(images[0], "Target")}`)!;
    assert.equal(createHash("sha256").update(media).digest("hex"), expected.picture.mediaSHA256);
    assert.deepEqual(media, [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1]);
  } finally { await fs.destroy(); }
});
