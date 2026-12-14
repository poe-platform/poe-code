import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {readZipArchiveEntries, runSofficeCli} from "./index.js";
import cases from "./fixtures/docx-odt-rotated-size/geometry.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

// Recorded size-only ODT corrections, verified pixel-exact against
// @matbee/libreoffice-converter 2.7.2 at 288 DPI. Inputs retain original XML and
// image bytes with unused package parts removed. Other cases reuse margin fixtures.
for (const {name, width, height, transform} of cases) it(`exports Writer shape dimensions and placement (${name})`, async () => {
  const directory = name.includes("48x48") ? "docx-odt-rotated-size" : "docx-odt-rotated-margins";
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${directory}/${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const entries = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), width);
  assert.equal(attr(frame, "height"), height);
  assert.equal(attr(frame, "transform"), transform);
  assert.equal(attr(frame, "anchor-type"), "as-char");
  const graphic = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  assert.equal(attr(graphic, "parent-style-name"), undefined);
  const image = frame.children.find(node => node.localName === "image")!;
  const media = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), media);
  assert.equal(nodes.flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join(""), "BeforeAfter");
  assert.deepEqual(input, original);
});
