import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {encodePng} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-text-frames/reference.json", import.meta.url), "utf8")) as {
  font: string; size: string; color: string;
  cases: {id: string; sha256: string; paragraphs: string[]; anchor?: string; extent?: {cx: string; cy: string}; positionH?: {relativeFrom: string; offset: string}; positionV?: {relativeFrom: string; offset: string}}[];
};
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "output"]);
    return parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml")));
  } finally {await fs.destroy();}
}

// Expectations recorded from real LibreOffice WASM exports; no reference runtime in tests.
for (const expected of reference.cases) it(`preserves editable ODT text frames (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-text-frames/odt-text-frames-${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const root = await convert(input), nodes = [...elements(root)];
  const boxes = nodes.filter(n => n.localName === "txbxContent");
  assert.equal(boxes.length, expected.anchor ? 1 : 0);
  const body = nodes.find(n => n.localName === "body")!;
  assert.equal(body.children.filter(n => n.localName === "p").length, expected.id === "body-text" ? 4 : 2);
  if (!expected.anchor) {
    assert.deepEqual(nodes.filter(n => n.localName === "t").map(n => n.text), expected.id === "body-text" ? ["BEFORE AFTER", "BODY SECOND", "BOX FIRST", "BOX SECOND"] : ["BEFORE AFTER", "BODY SECOND"]);
    return;
  }
  assert.deepEqual(body.children.filter(n => n.localName === "p").map(p => p.children.filter(n => n.localName === "r").flatMap(r => r.children.filter(n => n.localName === "t").map(n => n.text)).join("")), ["BEFORE  AFTER", "BODY SECOND"]);
  assert.ok(boxes[0]!.children.every(n => n.localName === "p"));
  const shape = nodes.find(n => n.localName === expected.anchor)!;
  assert.ok(shape);
  const extent = shape.children.find(n => n.localName === "extent");
  assert.equal(attribute(extent, "cx"), expected.extent!.cx);
  assert.equal(attribute(extent, "cy"), expected.extent!.cy);
  for (const axis of ["H", "V"] as const) {
    const pos = expected[`position${axis}`];
    if (!pos) continue;
    const node = shape.children.find(n => n.localName === `position${axis}`)!;
    assert.equal(attribute(node, "relativeFrom"), pos.relativeFrom);
    assert.equal(node.children.find(n => n.localName === "posOffset")?.text, pos.offset);
  }
  assert.equal(attribute(shape.children.find(n => n.localName === "docPr"), "name"), "AuditBox");
  const bodyPr = nodes.find(n => n.localName === "bodyPr");
  for (const edge of ["lIns", "rIns", "tIns", "bIns"]) assert.equal(attribute(bodyPr, edge), "0");
  assert.deepEqual(boxes[0]!.children.filter(n => n.localName === "p").map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  for (const run of [...elements(boxes[0]!)].filter(n => n.localName === "r")) {
    const properties = run.children.find(n => n.localName === "rPr")!;
    assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), reference.font);
    assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), reference.size);
    assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), reference.color);
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
function document(text: string, width = "216pt") {
  return createStoredZipArchive({
    "styles.xml": encode('<office:document-styles><office:styles><style:style style:name="FrameParent" style:family="graphic"><style:graphic-properties style:horizontal-rel="page-content" style:vertical-rel="paragraph" style:wrap="run-through" fo:padding="3pt"/></style:style><style:style style:name="Box" style:family="paragraph"><style:paragraph-properties fo:text-align="right" fo:margin-top="6pt" fo:margin-bottom="9pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:color="#0066cc"/></style:style></office:styles></office:document-styles>'),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="Frame" style:family="graphic" style:parent-style-name="FrameParent"/></office:automatic-styles><office:body><office:text><text:p>Before<draw:frame draw:style-name="Frame" draw:name="Box &amp; name" text:anchor-type="paragraph" svg:width="${width}" svg:height="90pt" svg:x="-6pt" svg:y="12pt"><draw:text-box><text:p text:style-name="Box">${text}</text:p><text:p/></draw:text-box></draw:frame>After</text:p></office:text></office:body></office:document-content>`)
  });
}
it("preserves inherited frame geometry and nested paragraph properties", async () => {
  const nodes = [...elements(await convert(document("Editable<text:line-break/>Second line")))];
  const box = nodes.find(n => n.localName === "txbxContent")!;
  assert.equal(box.children.length, 2);
  const properties = box.children[0]!.children.find(n => n.localName === "pPr")!;
  assert.equal(attribute(properties.children.find(n => n.localName === "jc"), "val"), "right");
  const spacing = properties.children.find(n => n.localName === "spacing");
  assert.equal(attribute(spacing, "before"), "120");
  assert.equal(attribute(spacing, "after"), "180");
  assert.equal(nodes.filter(n => n.localName === "br").length, 1);
  const horizontal = nodes.find(n => n.localName === "positionH")!;
  assert.equal(attribute(horizontal, "relativeFrom"), "margin");
  assert.equal(horizontal.children[0]!.text, "-76200");
  const vertical = nodes.find(n => n.localName === "positionV")!;
  assert.equal(attribute(vertical, "relativeFrom"), "paragraph");
  assert.equal(vertical.children[0]!.text, "152400");
  const bodyPr = nodes.find(n => n.localName === "bodyPr");
  for (const edge of ["lIns", "rIns", "tIns", "bIns"]) assert.equal(attribute(bodyPr, edge), "38100");
  assert.equal(attribute(nodes.find(n => n.localName === "docPr"), "name"), "Box & name");
});

it("streams large editable frame text through bounded storage writes", async t => {
  const text = "a".repeat(17000) + "&amp;🚀";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const nodes = [...elements(await convert(document(text)))];
  const box = nodes.find(n => n.localName === "txbxContent")!;
  assert.equal([...elements(box)].filter(n => n.localName === "t").map(n => n.text).join(""), "a".repeat(17000) + "&🚀");
});

for (const mode of ["storage failure", "cancel frame", "cancel publication"] as const)
it(`preserves input and destination and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("Editable"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes).includes("<wps:txbx>")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel frame") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});

it("keeps text-frame and picture drawing identities distinct", async () => {
  const picture = '<draw:frame text:anchor-type="as-char" svg:width="12pt" svg:height="12pt"><draw:image xlink:href="Pictures/dot.png"/></draw:frame>';
  const frame = '<draw:frame text:anchor-type="as-char" svg:width="36pt" svg:height="24pt"><draw:text-box><text:p>Frame</text:p></draw:text-box></draw:frame>';
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content><office:body><office:text><text:p>${picture}${frame}${picture}${frame}</text:p></office:text></office:body></office:document-content>`),
    "Pictures/dot.png": encodePng({width: 1, height: 1, data: Uint8Array.of(0, 0, 255, 255)})
  });
  const nodes = [...elements(await convert(input))], drawings = nodes.filter(n => n.localName === "docPr");
  assert.equal(drawings.length, 4);
  assert.equal(new Set(drawings.map(n => attribute(n, "id"))).size, 4);
  assert.equal(nodes.filter(n => n.localName === "txbxContent").length, 2);
  assert.deepEqual(nodes.filter(n => n.localName === "blip").map(n => attribute(n, "embed")), ["image1", "image2"]);
});
