import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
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
for (const expected of reference.cases) it(`preserves picture hyperlinks (${expected.file})`, async () => {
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
      assert.equal(attribute(link, "TargetMode"), expected.href.startsWith("#") ? undefined : "External");
      if (expected.href.startsWith("#")) {
        const target = nodes.find(node => node.localName === "bookmarkStart" && attribute(node, "name") === expected.href!.slice(1));
        assert.ok(target, "picture target resolves to the named bookmark");
        const paragraph = nodes.find(node => node.localName === "p" && [...elements(node)].includes(target));
        assert.equal([...elements(paragraph!)].filter(node => node.localName === "t").map(node => node.text).join(""), "Body marker");
        assert.equal(nodes.filter(node => node.localName === "bookmarkEnd" && attribute(node, "id") === attribute(target, "id")).length, 1);
      }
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

for (const internal of [false, true]) it(`keeps adjacent picture and text links separate across storage chunks (internal: ${internal})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not fetch picture destinations"); });
  const write = PagedStorage.prototype.write;
  let largest = 0;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largest = Math.max(largest, bytes.length);
    await write.call(this, position, bytes);
  });
  const fixture = await readFile(new URL("./fixtures/odt-docx-picture-links/odt-picture-links-png-plain.odt", import.meta.url));
  const [path, media] = [...readZipArchiveEntries(fixture)].find(([name]) => name.startsWith("Pictures/"))!;
  const frame = `<draw:frame text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="${path}"/></draw:frame>`;
  const target = `${internal ? "#" : "https://example.com/"}${"é".repeat(10000)}?a=1&amp;b=2#figure`;
  const bookmark = internal ? `<text:bookmark text:name="${target.slice(1).replaceAll("&", "&amp;")}"/>` : "";
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text><text:p>${bookmark}<text:a xlink:href="https://example.com/before">Before</text:a><draw:a xlink:href="${target.replaceAll("&", "&amp;")}">${frame}</draw:a>${frame}<draw:a xlink:href=""/>${frame}<draw:a xlink:href="mailto:reader@example.com">${frame}</draw:a><text:a xlink:href="https://example.com/after">After</text:a></text:p></office:text></office:body></office:document-content>`),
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
    const links = relationships.filter(node => attribute(node, "Type")?.endsWith("/hyperlink"));
    assert.equal(links.length, 4);
    for (const link of links) assert.equal(attribute(link, "TargetMode"), attribute(link, "Target")!.startsWith("#") ? undefined : "External");
    if (internal) assert.equal(attribute(nodes.find(node => node.localName === "bookmarkStart"), "name"), target.slice(1));
    assert.ok(largest <= 16384, `largest storage write: ${largest}`);
    assert.equal(fetch.mock.callCount(), 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally { await fs.destroy(); }
});
