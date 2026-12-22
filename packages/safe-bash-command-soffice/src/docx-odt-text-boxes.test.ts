import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

// Authored Writer fixtures and recorded exports from actual
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Original DOCXs contain both WPS and VML; controls retain either branch or a soft break.
const samples = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/docx-odt-text-boxes.json.gz", import.meta.url))).toString()) as {
  id: string; input: string; sha256: string; body: string[];
  shapes: {kind: string; anchor: string; width: number; height: number; x: number; y: number}[];
}[];
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (["custom-shape", "frame"].includes(node.localName)) return "\ufffc";
  if (node.localName === "s") return " ";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

for (const sample of samples) it(`preserves editable DOCX text boxes in ODT: ${sample.id}`, async () => {
  const source = Buffer.from(sample.input, "base64"), original = Buffer.from(source);
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.sha256);
  const files = new Map<string, Uint8Array>([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, original);
  const parts = readZipArchiveEntries(files.get("/input.odt")!);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml"))))];
  const body = nodes.find(n => n.localName === "body")!.children[0]!;
  const shapes = nodes.filter(n => ["custom-shape", "frame"].includes(n.localName));
  assert.equal(shapes.length, sample.shapes.length);
  assert.deepEqual(body.children.filter(n => n.localName === "p").map(text),
    sample.body);
  for (const [index, shape] of shapes.entries()) {
    const expected = sample.shapes[index]!;
    assert.equal(shape.localName, expected.kind);
    assert.equal(attr(shape, "anchor-type"), expected.anchor);
    const graphic = nodes.find(n => n.localName === "style" && attr(n, "name") === attr(shape, "style-name"))!.children[0]!;
    assert.equal(attr(graphic, "fill"), expected.kind === "frame" ? "solid" : "none");
    assert.equal(attr(graphic, "border"), expected.kind === "frame" ? "0.06pt solid #000000" : undefined);
    for (const key of ["width", "height", "x", "y"] as const)
      assert.ok(Math.abs(parseFloat(attr(shape, key) ?? "0") - expected[key]) < 0.1, `${key}: ${attr(shape, key)} vs ${expected[key]}`);
    assert.ok([...elements(body.children.find(n => n.localName === "p")!)].includes(shape));
    const paragraphs = [...elements(shape)].filter(n => n.localName === "p");
    assert.deepEqual(paragraphs.map(text), sample.id.endsWith("single") ? ["BOX FIRST"] : sample.id.endsWith("softbreak") ? ["BOX FIRST\nBOX SECOND"] : ["BOX FIRST", "BOX SECOND"]);
    for (const span of [...elements(shape)].filter(n => n.localName === "span" && text(n).trim())) {
      const style = nodes.find(n => n.localName === "style" && attr(n, "name") === attr(span, "style-name"))!;
      const properties = style.children.find(n => n.localName === "text-properties")!;
      assert.equal(attr(properties, "font-size"), "12pt");
      assert.equal(attr(properties, "color")?.toLowerCase(), "#0066cc");
      assert.equal(attr(properties, "font-family"), "Arial");
    }
  }
});

const paragraph = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
const box = (value: string) => `<w:drawing><wp:anchor><wp:positionH relativeFrom="margin"><wp:posOffset>127000</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>-254000</wp:posOffset></wp:positionV><wp:extent cx="2743200" cy="1143000"/><wps:wsp><wps:txbx><w:txbxContent>${paragraph(value)}</w:txbxContent></wps:txbx><wps:bodyPr lIns="0" tIns="12700" rIns="25400" bIns="38100"/></wps:wsp></wp:anchor></w:drawing>`;
const document = (content: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:body><w:p><w:r><w:t>Before</w:t>${content}<w:t>After</w:t></w:r></w:p></w:body></w:document>`)});

it("retains multiple text-box anchors, source coordinate relations and insets", async () => {
  const files = new Map([["/input.docx", document(box("One") + box("Two"))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(files.get("/input.odt")!).get("content.xml"))))];
  const body = nodes.find(n => n.localName === "body")!.children[0]!;
  assert.deepEqual(body.children.filter(n => n.localName === "p").map(text), ["Before\ufffc\ufffcAfter"]);
  const shapes = nodes.filter(n => n.localName === "custom-shape");
  assert.deepEqual(shapes.map(shape => text(shape.children.find(n => n.localName === "p")!)), ["One", "Two"]);
  for (const shape of shapes) {
    assert.equal(attr(shape, "x"), "10pt"); assert.equal(attr(shape, "y"), "-20pt");
    assert.equal(attr(shape, "anchor-type"), "char");
    const properties = nodes.find(n => n.localName === "style" && attr(n, "name") === attr(shape, "style-name"))!.children[0]!;
    assert.equal(attr(properties, "horizontal-rel"), "page-content");
    assert.equal(attr(properties, "vertical-rel"), "paragraph");
    assert.deepEqual(["left", "top", "right", "bottom"].map(edge => attr(properties, `padding-${edge}`)), ["0pt", "1pt", "2pt", "3pt"]);
  }
});

for (const mode of ["command", "alias", "input limit", "output limit", "cancel", "nested"] as const)
it(`publishes text boxes atomically through the command API: ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  const source = mode === "nested" ? document(box(box("Nested"))) : Buffer.from(samples.find(s => s.id === "page-double")!.input, "base64");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.odt", previous);
    if (mode === "cancel") controller.abort(new Error("cancel text-box conversion"));
    let stderr = "";
    const command = mode === "alias" ? createLibreofficeCommand() : createSofficeCommand({limits: mode === "input limit" ? {maxInputBytes: 8} : mode === "output limit" ? {maxOutputBytes: 8} : {}});
    const execute = async () => command.execute({command: mode === "alias" ? "libreoffice" : "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "odt", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (mode === "input limit" || mode === "output limit" || mode === "cancel") await assert.rejects(execute);
    else {
      const result = await execute();
      assert.equal(result.exitCode, mode === "nested" ? 1 : 0, stderr);
      if (mode === "nested") assert.ok(stderr.includes("Unsupported nested DOCX text box"));
    }
    const output = await readFuseFile(fs, "/input.odt");
    if (mode === "command" || mode === "alias") {
      const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml"))))];
      assert.equal(nodes.filter(n => n.localName === "custom-shape").length, 1);
    } else assert.deepEqual(output, previous);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), source), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
