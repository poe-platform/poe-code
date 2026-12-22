import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";
import reference from "./fixtures/odt-docx-picture-links/reference.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

// Recorded WASM destinations and picture markup; no live reference conversion in CI.
for (const expected of reference.cases) it(`preserves external picture hyperlinks (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-links/${expected.file}`, import.meta.url)));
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
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels"))).children;
    const clicks = nodes.filter(node => node.localName === "hlinkClick");
    assert.equal(clicks.length, expected.href ? 2 : 0);
    if (expected.href) {
      const ids = clicks.map(node => attribute(node, "id"));
      assert.equal(ids[0], ids[1], "both picture click properties share one relationship");
      for (const parent of ["docPr", "cNvPr"]) {
        assert.equal(nodes.find(node => node.localName === parent)?.children.filter(node => node.localName === "hlinkClick").length, 1);
      }
      const link = relationships.find(node => attribute(node, "Id") === ids[0]);
      assert.equal(attribute(link, "Type"), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink");
      assert.equal(attribute(link, "TargetMode"), "External");
      assert.equal(attribute(link, "Target"), expected.href);
    }
    const textLinks = nodes.filter(node => node.localName === "hyperlink");
    assert.equal(textLinks.length, expected.links.length);
    for (const [index, link] of textLinks.entries()) {
      assert.equal([...elements(link)].filter(node => node.localName === "t").map(node => node.text).join(""), expected.links[index]!.text);
    }
    assert.equal(relationships.filter(node => attribute(node, "Type")?.endsWith("/hyperlink")).length, Number(Boolean(expected.href)) + expected.links.length);
    assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), expected.text);
    const drawings = nodes.filter(node => node.localName === "inline");
    assert.equal(drawings.length, 1);
    for (const name of ["distT", "distB", "distL", "distR"]) assert.equal(attribute(drawings[0], name), "0");
    for (const [name, value] of Object.entries(expected.pictures[0]!.extent)) {
      assert.equal(attribute(nodes.find(node => node.localName === "extent"), name), value);
      assert.equal(attribute(nodes.find(node => node.localName === "ext"), name), value);
    }
    const image = relationships.find(node => attribute(node, "Id") === attribute(nodes.find(node => node.localName === "blip"), "embed"));
    const media = parts.get(`word/${attribute(image, "Target")}`)!;
    assert.equal(createHash("sha256").update(media).digest("hex"), expected.pictures[0]!.mediaSHA256);
    assert.deepEqual(media, [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1]);
  } finally { await fs.destroy(); }
});

it("keeps adjacent picture and text links separate across storage chunks", async () => {
  const fixture = await readFile(new URL("./fixtures/odt-docx-picture-links/odt-picture-links-png-plain.odt", import.meta.url));
  const [path, media] = [...readZipArchiveEntries(fixture)].find(([name]) => name.startsWith("Pictures/"))!;
  const frame = `<draw:frame text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="${path}"/></draw:frame>`;
  const target = `https://example.com/${"é".repeat(10000)}?a=1&b=2#figure`;
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink"><office:body><office:text><text:p><text:a xlink:href="https://example.com/before">Before</text:a><draw:a xlink:href="${target.replaceAll("&", "&amp;")}">${frame}</draw:a>${frame}<draw:a xlink:href=""/>${frame}<draw:a xlink:href="mailto:reader@example.com">${frame}</draw:a><text:a xlink:href="https://example.com/after">After</text:a></text:p></office:text></office:body></office:document-content>`),
    [path]: media
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels"))).children;
    const destination = (node: XmlElement) => attribute(relationships.find(rel => attribute(rel, "Id") === attribute(node, "id")), "Target");
    const pictures = nodes.filter(node => node.localName === "inline");
    assert.equal(pictures.length, 4);
    assert.deepEqual(pictures.map(node => [...elements(node)].filter(child => child.localName === "hlinkClick").map(destination)), [[target, target], [], [], ["mailto:reader@example.com", "mailto:reader@example.com"]]);
    assert.deepEqual(nodes.filter(node => node.localName === "hyperlink").map(destination), ["https://example.com/before", "https://example.com/after"]);
    assert.equal(relationships.filter(node => attribute(node, "Type")?.endsWith("/hyperlink")).length, 4);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally { await fs.destroy(); }
});
