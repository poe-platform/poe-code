import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import reference from "./fixtures/odt-docx-page-picture/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

for (const expected of reference.cases) it(`retains page-relative DOCX picture geometry (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-page-picture/${expected.file}`, import.meta.url)));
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
    assert.equal(drawings.length, expected.pictures.length);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const images = relationships.children.filter(node => attribute(node, "Type")?.endsWith("/image"));
    assert.equal(images.length, expected.pictures.length);
    for (const [index, picture] of expected.pictures.entries()) {
      const drawing = drawings[index]!;
      assert.ok([...elements(paragraphs[picture.paragraph]!)].includes(drawing), "keep the owning paragraph");
      const holder = drawing.children[0]!;
      assert.equal(holder.localName, picture.holder);
      for (const [name, value] of Object.entries(picture.attrs)) assert.equal(attribute(holder, name), value, name);
      const children = [...elements(holder)];
      for (const extent of ["extent", "ext"]) {
        const node = children.find(n => n.localName === extent);
        for (const [name, value] of Object.entries(picture.extent)) assert.equal(attribute(node, name), value, extent);
      }
      assert.deepEqual(children.filter(n => n.localName === "posOffset").map(n => n.text), picture.position);
      if (picture.holder === "anchor") {
        for (const axis of ["positionH", "positionV"]) assert.equal(attribute(children.find(n => n.localName === axis), "relativeFrom"), "page");
        const simple = children.find(n => n.localName === "simplePos");
        assert.equal(attribute(simple, "x"), "0");
        assert.equal(attribute(simple, "y"), "0");
        assert.equal(children.filter(n => n.localName.startsWith("wrap")).length, 1);
        assert.ok(children.some(n => n.localName === "wrapNone"), "floating pictures must not displace text");
      }
      const relationship = images.find(n => attribute(n, "Id") === attribute(children.find(n => n.localName === "blip"), "embed"));
      assert.ok(relationship);
      const media = parts.get(`word/${attribute(relationship, "Target")}`)!;
      assert.equal(createHash("sha256").update(media).digest("hex"), picture.mediaSHA256);
      const sourceImage = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"));
      assert.deepEqual(media, sourceImage![1]);
    }
  } finally { await fs.destroy(); }
});
