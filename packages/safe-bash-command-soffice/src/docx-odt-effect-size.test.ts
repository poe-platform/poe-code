import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import cases from "./fixtures/docx-odt-effect-size.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Recorded from @matbee/libreoffice-converter 2.7.2 (LibreOfficeDev 24.8.8.0.0).
// Changing only these frame dimensions made all nine two-page body renders
// pixel-exact at 144 DPI. The fixture retains original XML/media; unused parts
// are omitted. All cases differ only in their DrawingML effect list.
for (const test of [...cases, {name: "plain", effect: "", width: "48pt", height: "24pt"}])
it(`preserves unrotated body picture dimensions (${test.name})`, async () => {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-odt-effect-size.docx", import.meta.url))));
  entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml")).replace(cases[0]!.effect, test.effect)));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(output.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  // ODF inches and millimeters resolve to the same hundredth-mm shape size.
  for (const dimension of ["width", "height"] as const) {
    const expected = test[dimension];
    assert.equal(attr(frame, dimension), expected.endsWith("in") ? `${Math.round(parseFloat(expected) * 2540) / 100}mm` : expected);
  }
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "transform"), undefined);
  const graphic = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  assert.equal(attr(graphic, "parent-style-name"), test.name === "plain" ? "Graphics" : undefined);
  const properties = graphic.children.find(node => node.localName === "graphic-properties")!;
  for (const side of ["left", "right", "top", "bottom"]) assert.equal(attr(properties, `margin-${side}`), "0pt");
  assert.equal(attr(properties, "vertical-pos"), "top");
  assert.equal(attr(properties, "vertical-rel"), "baseline");
  assert.equal(nodes.filter(node => attr(node, "break-before") === "page").length, 1);
  assert.equal(text(nodes[0]!), "Page 1Page 2");
  const image = frame.children.find(node => node.localName === "image")!;
  assert.deepEqual(output.get(attr(image, "href")!), entries.get("word/media/image1.png"));
  const styles = [...elements(parseXml(decode(output.get("styles.xml")), {retainContent: true}))];
  assert.equal(text(styles[0]!), "Header textAfter");
  assert.deepEqual(input, original);
});
