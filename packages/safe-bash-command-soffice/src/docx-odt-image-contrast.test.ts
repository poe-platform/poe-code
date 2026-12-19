import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

for (const mode of ["contrast", "control", "table"] as const) it(`retains DOCX picture contrast in ODT (${mode})`, async () => {
  const fixture = mode === "control" ? "docx-odt-image-margins/zero.docx" : "docx-image-contrast.docx";
  let input: Uint8Array = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)));
  if (mode === "table") {
    const entries = readZipArchiveEntries(input);
    const document = decode(entries.get("word/document.xml"))
      .replace("<w:body>", "<w:body><w:tbl><w:tr><w:tc>")
      .replace("<w:sectPr", "</w:tc></w:tr></w:tbl><w:sectPr");
    entries.set("word/document.xml", new TextEncoder().encode(document));
    input = createStoredZipArchive(Object.fromEntries(entries));
  }
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const entries = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  // Selected graphic properties recorded from LibreOffice WASM 2.7.2.
  assert.equal(attr(properties, "contrast") ?? "0%", mode === "control" ? "0%" : "20%");
  assert.equal(attr(properties, "luminance") ?? "0%", "0%");
  assert.equal(attr(frame, "width"), "72pt");
  assert.equal(attr(frame, "height"), "36pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "transform"), undefined);
  for (const side of ["left", "top", "right", "bottom"])
    assert.equal(attr(properties, `margin-${side}`) ?? "0pt", "0pt");
  const image = frame.children.find(node => node.localName === "image")!;
  const media = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), media);
  assert.equal(nodes.flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join(""), "BeforeAfter");
  assert.deepEqual(files.get("/source.docx"), original);
});

for (const [value, expected] of [["-20000", "-20%"], ["0", "0%"], ["100001", undefined], ["NaN", undefined]] as const)
  it(`handles authored DOCX contrast ${value}`, async () => {
    const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-image-contrast.docx", import.meta.url))));
    entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml")).replace('contrast="20000"', `contrast="${value}"`)));
    const previous = new TextEncoder().encode("previous ODT");
    const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(entries))], ["/source.odt", previous]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, expected === undefined ? 1 : 0, result.stderr);
    if (expected === undefined) {
      assert.ok(result.stderr.includes("Invalid DOCX picture contrast"));
      assert.deepEqual(files.get("/source.odt"), previous);
    } else {
      const output = readZipArchiveEntries(files.get("/source.odt")!);
      const nodes = [...elements(parseXml(decode(output.get("content.xml"))))];
      assert.ok(nodes.some(node => node.localName === "graphic-properties" && attr(node, "contrast") === expected));
    }
  });
