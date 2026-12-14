import assert from "node:assert/strict";
import {it} from "node:test";
import {encodePng} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
// The first seven flows were recorded with @matbee/libreoffice-converter 2.7.2.
// Additional cases cover image-only paragraphs, whitespace, and a UTF-8 image marker across a read boundary.
const flows = {
  middle: ["Before [IMAGE] After"], first: ["[IMAGE]Before  After"], last: ["Before  After[IMAGE]"],
  two: ["Before [IMAGE] Middle [IMAGE] After"],
  "middle-narrow": ["Before [IMAGE] After"], "two-narrow": ["Before [IMAGE] Middle [IMAGE] After"],
  separate: ["Before ", "[IMAGE]", " After"], adjacent: ["Before [IMAGE][IMAGE] After"],
  "images-only": ["[IMAGE][IMAGE]"], "three-images": ["[IMAGE][IMAGE][IMAGE]"],
  "one-run": ["[IMAGE][IMAGE]"], "empty-text": ["[IMAGE][IMAGE]"],
  "image-tab": ["[IMAGE]\t[IMAGE]"], "image-space": ["[IMAGE] [IMAGE]"],
  "separate-images": ["[IMAGE]", "[IMAGE]"],
  boundary: ["é".repeat(8191) + " [IMAGE] café  "]
};
const picture = '<w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="609600" cy="304800"/><a:blip r:embed="pic"/></wp:inline></w:drawing>';
const drawing = `<w:r><w:rPr><w:b/><w:color w:val="234567"/></w:rPr>${picture}</w:r>`;
const run = (value: string) => `<w:r><w:rPr><w:b/><w:color w:val="234567"/></w:rPr><w:t xml:space="preserve">${value.split("\t").join("</w:t><w:tab/><w:t xml:space=\"preserve\">")}</w:t></w:r>`;
function document(name: keyof typeof flows) {
  const encode = (value: string) => new TextEncoder().encode(value);
  const body = flows[name].map(paragraph => `<w:p><w:pPr><w:jc w:val="right"/><w:spacing w:before="120" w:after="180"/></w:pPr>${name === "one-run" ? `<w:r>${picture.repeat(2)}</w:r>` : paragraph.split("[IMAGE]").map(value => value || name === "empty-text" ? run(value) : "").join(drawing)}</w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="${name.endsWith("narrow") ? 4200 : 12240}" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="pic" Target="media/pic.png"/></Relationships>'),
    "word/media/pic.png": encodePng({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255)})
  });
}
function flow(node: XmlElement): string {
  if (node.localName === "frame") return "[IMAGE]";
  if (node.localName === "tab") return "\t";
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? flow(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, input: Uint8Array, expected: string[]) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const paragraphs = nodes.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(flow), expected);
  const properties = (node: XmlElement, kind: string) => nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))?.children.find(child => child.localName === kind);
  for (const paragraph of paragraphs) {
    const style = properties(paragraph, "paragraph-properties")!;
    assert.equal(attr(style, "text-align"), "right");
    assert.equal(attr(style, "margin-top"), "6pt");
    assert.equal(attr(style, "margin-bottom"), "9pt");
  }
  for (const span of nodes.filter(node => node.localName === "span" && flow(node).replaceAll("[IMAGE]", "").length)) {
    const style = properties(span, "text-properties")!;
    assert.equal(attr(style, "font-weight"), "bold");
    assert.equal(attr(style, "color"), "#234567");
  }
  for (const frame of nodes.filter(node => node.localName === "frame")) {
    assert.equal(attr(frame, "anchor-type"), "as-char");
    assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
    const graphic = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
    // The recorded Writer output inherits Graphics; a parentless automatic
    // style changes frame dimensions and the inline baseline by one twip.
    assert.equal(attr(graphic, "parent-style-name"), "Graphics");
    const margins = properties(frame, "graphic-properties")!;
    assert.equal(attr(margins, "vertical-pos"), "top");
    assert.equal(attr(margins, "vertical-rel"), "baseline");
    for (const side of ["left", "right", "top", "bottom"]) assert.equal(attr(margins, `margin-${side}`), "0pt");
    const image = frame.children.find(node => node.localName === "image")!;
    assert.deepEqual(entries.get(attr(image, "href")!), readZipArchiveEntries(input).get("word/media/pic.png"));
  }
}
for (const name of Object.keys(flows) as (keyof typeof flows)[]) it(`keeps DOCX ${name} pictures in their authored ODT paragraphs`, async () => {
  const input = document(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, flows[name]);
  assert.deepEqual(input, original);
});
it("keeps rotated image-only frames together with their original media and geometry", async () => {
  const entries = readZipArchiveEntries(document("images-only"));
  entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml")).replaceAll("</wp:inline>", '<a:xfrm rot="1800000"/></wp:inline>')));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(output.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(flow), flows["images-only"]);
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 2);
  for (const frame of frames) {
    assert.equal(attr(frame, "anchor-type"), "as-char");
    assert.equal(attr(frame, "width"), "16.94mm"); assert.equal(attr(frame, "height"), "8.47mm");
    assert.ok(attr(frame, "transform")?.startsWith("rotate (-0.5235987755982988) translate ("));
    const image = frame.children.find(node => node.localName === "image")!;
    assert.deepEqual(output.get(attr(image, "href")!), entries.get("word/media/pic.png"));
  }
  assert.deepEqual(input, original);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps inline-picture ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("image-tab"), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('<draw:frame')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      if (mode === "publish") throw failure;
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), input, flows["image-tab"]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
