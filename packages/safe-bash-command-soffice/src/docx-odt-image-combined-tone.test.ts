import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {encodePng} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

for (const mode of ["combined", "control", "table", "alpha", "positive", "fractional"] as const) it(`bakes combined DOCX picture tone into ODT (${mode})`, async () => {
  const fixture = mode === "control" ? "docx-odt-image-margins/zero.docx" : "docx-image-combined-tone.docx";
  let input: Uint8Array = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)));
  if (mode === "table" || mode === "alpha" || mode === "positive" || mode === "fractional") {
    const parts = readZipArchiveEntries(input);
    if (mode === "table") parts.set("word/document.xml", new TextEncoder().encode(decode(parts.get("word/document.xml"))
      .replace("<w:body>", "<w:body><w:tbl><w:tr><w:tc>")
      .replace("<w:sectPr", "</w:tc></w:tr></w:tbl><w:sectPr")));
    else parts.set([...parts.keys()].find(path => path.startsWith("word/media/"))!, encodePng({
      width: 2, height: 1, data: Uint8Array.of(0, 64, 128, 0, 192, 254, 255, 127)
    }));
    if (mode === "positive" || mode === "fractional") parts.set("word/document.xml", new TextEncoder().encode(
      decode(parts.get("word/document.xml")).replace('bright="10000" contrast="-15000"',
        mode === "positive" ? 'bright="-10000" contrast="15000"' : 'bright="10999" contrast="-15999"')));
    input = createStoredZipArchive(Object.fromEntries(parts));
  }
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), "72pt");
  assert.equal(attr(frame, "height"), "36pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  const image = frame.children.find(node => node.localName === "image")!;
  const bytes = parts.get(attr(image, "href")!)!;
  const pixels = decodePngImage(bytes);
  const source = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  const originalPixels = decodePngImage(source);
  assert.equal(pixels.width, originalPixels.width);
  assert.equal(pixels.height, originalPixels.height);
  if (mode === "alpha" || mode === "positive" || mode === "fractional") {
    // LibreOffice Bitmap::Adjust MSO brightness: half before/after contrast,
    // with a single rounded, saturated channel result and untouched alpha.
    assert.deepEqual(pixels.data, mode === "positive" ? Uint8Array.of(0, 25, 100, 0, 175, 248, 249, 127)
      : Uint8Array.of(43, 97, 152, 0, 206, 255, 255, 127));
  } else {
    const counts = new Map<string, number>();
    for (let index = 0; index < pixels.data.length; index += 4) {
      const color = [...pixels.data.subarray(index, index + 4)].join(",");
      counts.set(color, (counts.get(color) ?? 0) + 1);
      const expected = originalPixels.data.subarray(index, index + 4).map((channel, component) =>
        mode !== "control" && component !== 3 && channel === 0 ? 43 : channel);
      assert.deepEqual(pixels.data.subarray(index, index + 4), expected, `pixel ${index / 4}`);
    }
    // Four 800-pixel blocks recorded from LibreOffice WASM 2.7.2.
    assert.equal(counts.size, 4);
    assert.deepEqual([...counts.values()], [800, 800, 800, 800]);
    if (mode === "control") assert.deepEqual(bytes, source);
  }
  assert.equal(attr(properties, "luminance") ?? "0%", "0%");
  assert.equal(attr(properties, "contrast") ?? "0%", "0%");
  assert.deepEqual(files.get("/source.docx"), original);
});
