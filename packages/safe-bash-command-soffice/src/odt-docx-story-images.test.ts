import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";
import expected from "./fixtures/odt-docx-story-images/expected.json" with {type: "json"};

const attribute = (node: XmlElement, name: string) => node.attributes.find(value => value.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }} });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
  } finally {await fs.destroy();}
}

for (const sample of expected) test(`ODT DOCX preserves recorded story images: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-story-images/${sample.name}.odt`, import.meta.url)));
  const output = await convert(input);
  const xml = (path: string) => {
    assert.ok(output.has(path), `missing ${path}`);
    return parseXml(new TextDecoder().decode(output.get(path)));
  };
  const body = [...elements(xml("word/document.xml"))];
  const part = sample.story === "body" ? "document" : `${sample.story}1`;
  const story = [...elements(xml(`word/${part}.xml`))];
  const drawings = story.filter(node => node.localName === "drawing");
  assert.equal(drawings.length, sample.pictures.length);
  const rels = drawings.length ? xml(`word/_rels/${part}.xml.rels`).children : [];
  const order: ({text: string} | {image: number})[] = [];
  let image = 0, newParagraph = true;
  for (const node of story) {
    if (node.localName === "p") newParagraph = true;
    if (node.localName === "drawing") order.push({image: image++});
    if (node.localName === "t") {
      const last = order.at(-1);
      if (!newParagraph && last && "text" in last) last.text += node.text;
      else order.push({text: node.text});
      newParagraph = false;
    }
  }
  if (sample.story !== "body") {
    assert.deepEqual(order, sample.order);
    assert.deepEqual(body.filter(node => node.localName === "t").map(node => node.text), sample.body);
    assert.equal(body.filter(node => node.localName === "drawing").length, 0);
    assert.ok(!xml("word/_rels/document.xml.rels").children.some(node => attribute(node, "Type")?.endsWith("/image")));
  } else assert.deepEqual(order, sample.order);
  for (const [index, picture] of sample.pictures.entries()) {
    const drawing = [...elements(drawings[index]!)];
    assert.equal(drawing.filter(node => node.localName === "inline").length, 1);
    const extent = drawing.find(node => node.localName === "extent")!;
    assert.equal(attribute(extent, "cx"), String(picture.widthPoints * 12700));
    assert.equal(attribute(extent, "cy"), String(picture.heightPoints * 12700));
    const id = attribute(drawing.find(node => node.localName === "blip")!, "embed");
    const relationship = rels.find(node => attribute(node, "Id") === id);
    assert.ok(relationship, `missing story-local image ${id}`);
    assert.equal(attribute(relationship, "Type"), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image");
    const bytes = output.get(`word/${attribute(relationship, "Target")}`);
    assert.ok(bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), picture.sha256);
    assert.deepEqual(bytes, readZipArchiveEntries(input).get(picture.path));
    const extension = attribute(relationship, "Target")!.split(".").at(-1);
    assert.ok(xml("[Content_Types].xml").children.some(node => attribute(node, "Extension") === extension && attribute(node, "ContentType") === `image/${extension}`));
  }
});

test("ODT DOCX keeps header, footer, and body image relationships in their own parts", async () => {
  const input = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-story-images/header-arial-two-images.odt", import.meta.url))));
  const body = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-story-images/body-arial-png.odt", import.meta.url))));
  input.set("content.xml", body.get("content.xml")!);
  const styles = new TextDecoder().decode(input.get("styles.xml")).replace("Before ", '<text:a xlink:href="https://example.com/image">Before </text:a>');
  const start = styles.indexOf("<style:header>"), end = styles.indexOf("</style:header>");
  const footer = "<style:footer>" + styles.slice(start + "<style:header>".length, end) + "</style:footer>";
  input.set("styles.xml", new TextEncoder().encode(styles.replace("</style:master-page>", footer + "</style:master-page>")));
  const output = await convert(createStoredZipArchive(Object.fromEntries(input)));
  const ids: string[] = [];
  for (const [part, count] of [["header1", 2], ["footer1", 2], ["document", 1]] as const) {
    const story = [...elements(parseXml(new TextDecoder().decode(output.get(`word/${part}.xml`))))];
    const rels = parseXml(new TextDecoder().decode(output.get(`word/_rels/${part}.xml.rels`))).children;
    const relationships = rels.filter(node => attribute(node, "Type")?.endsWith("/image"));
    if (part !== "document") {
      const link = story.find(node => node.localName === "hyperlink");
      assert.ok(link);
      assert.equal(attribute(rels.find(node => attribute(node, "Id") === attribute(link, "id"))!, "Target"), "https://example.com/image");
    }
    assert.equal(relationships.length, count);
    const pictures = story.filter(node => node.localName === "blip");
    assert.equal(pictures.length, count);
    for (const picture of pictures) {
      const relationship = relationships.find(node => attribute(node, "Id") === attribute(picture, "embed"));
      assert.ok(relationship);
      const target = attribute(relationship, "Target")!;
      const source = target.endsWith(".png") ? "Pictures/picture.png" : "Pictures/picture.jpeg";
      assert.deepEqual(output.get(`word/${target}`), input.get(source));
    }
    ids.push(...story.filter(node => node.localName === "docPr").map(node => attribute(node, "id")!));
  }
  assert.equal(new Set(ids).size, 5, "drawing identifiers are unique across all parts");
});

for (const failure of ["missing-image", "invalid-image", "output-limit", "cancel"] as const) test(`ODT story image ${failure} preserves the source and previous output`, async () => {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-story-images/header-arial-png.odt", import.meta.url))));
  if (failure === "missing-image") entries.delete("Pictures/picture.png");
  if (failure === "invalid-image") entries.set("Pictures/picture.png", Uint8Array.of(1, 2, 3));
  const input = createStoredZipArchive(Object.fromEntries(entries)), previous = Uint8Array.of(4, 5, 6);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    if (failure === "cancel") controller.abort(new Error("cancelled"));
    const operation = createSofficeCommand({limits: failure === "output-limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel" || failure === "output-limit") await assert.rejects(async () => operation);
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  } finally {await fs.destroy();}
});
