import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
// Named definitions recorded from Matbee LibreOffice WASM 2.7.2 DOCX -> ODT.
// Flat caps; lengths and gaps are percentages of the stroke width.
const presets = [
  ["dash", "400%", undefined, "300%"], ["dot", "100%", undefined, "300%"],
  ["lgDash", "800%", undefined, "300%"], ["dashDot", "400%", "1", "300%"],
  ["lgDashDot", "800%", "1", "300%"], ["lgDashDotDot", "800%", "2", "300%"],
  ["sysDot", "100%", undefined, "100%"], ["sysDash", "300%", undefined, "100%"],
  ["sysDashDot", "300%", "1", "100%"], ["sysDashDotDot", "300%", "2", "100%"]
] as const;
async function source(patterns: readonly string[], mixed = false) {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-image-transform-plain.docx", import.meta.url))));
  let xml = decode(entries.get("word/document.xml"));
  const drawingStart = xml.indexOf("<w:drawing>"), drawingEnd = xml.indexOf("</w:drawing>") + "</w:drawing>".length;
  const drawing = xml.slice(drawingStart, drawingEnd).replace("<a:xfrm>", '<a:xfrm rot="1800000">');
  const pictures = patterns.map(pattern => drawing.replace("</pic:spPr>", `<a:ln w="38100"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:prstDash val="${pattern}"/></a:ln></pic:spPr>`));
  xml = xml.slice(0, drawingStart) + (mixed ? "<w:t>Inline</w:t>" : "") + pictures.join("</w:r></w:p><w:p><w:r>") + xml.slice(drawingEnd);
  entries.set("word/document.xml", encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}
function inspect(output: Uint8Array, input: Uint8Array, patterns: readonly string[]) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const named = [...elements(parseXml(decode(entries.get("styles.xml"))))].filter(node => node.localName === "stroke-dash");
  assert.equal(named.length, new Set(patterns).size);
  assert.equal(new Set(named.map(node => attr(node, "name"))).size, named.length);
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, patterns.length);
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  for (const [index, frame] of frames.entries()) {
    const expected = presets.find(row => row[0] === patterns[index])!;
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
    const properties = style.children.find(node => node.localName === "graphic-properties")!;
    assert.equal(attr(properties, "stroke"), "dash");
    assert.equal(attr(properties, "stroke-width"), "1.06mm");
    assert.equal(attr(properties, "stroke-color"), "#ff0000");
    assert.equal(attr(properties, "run-through"), "foreground");
    assert.equal(attr(style, "parent-style-name"), undefined);
    const dash = named.find(node => attr(node, "name") === attr(properties, "stroke-dash"));
    assert.ok(dash, `missing named definition for ${patterns[index]}`);
    assert.deepEqual(["style", "dots1", "dots1-length", "dots2", "dots2-length", "distance"].map(name => attr(dash, name)),
      ["rect", "1", expected[1], expected[2], expected[2] ? "100%" : undefined, expected[3]]);
    assert.ok(dash.attributes.every(attribute => attribute.name.startsWith("draw:")));
    assert.equal(attr(frame, "width"), "25.41mm"); assert.equal(attr(frame, "height"), "12.71mm");
    assert.equal(attr(frame, "transform"), "rotate (-0.5235987755982988) translate (18pt 3.552713678800501e-15pt)");
    const image = frame.children.find(node => node.localName === "image")!;
    assert.deepEqual(entries.get(attr(image, "href")!), original);
  }
  assert.equal(nodes.flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join(""),
    decode(readZipArchiveEntries(input).get("word/document.xml")).includes("Inline") ? "BeforeInlineAfter" : "BeforeAfter");
}
for (const patterns of [...presets.map(([name]) => [name]), ["dash", "dot", "dash"], ["dot", "dash"], presets.map(([name]) => name)])
  it(`retains named picture dash definitions: ${patterns.join(", ")}`, async () => {
    const input = await source(patterns), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, input, patterns);
    assert.deepEqual(input, original);
  });
it("retains a dashed picture in a mixed text/image run", async () => {
  const input = await source(["lgDashDotDot"], true), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, ["lgDashDotDot"]);
});
for (const mode of ["success", "storage", "cancel"] as const) it(`streams dash definitions with atomic output and cleanup: ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await source(["dash", "dot"]), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let injected = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<draw:stroke-dash ")) {
      injected = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--headless", "--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(async () => await pending, error => error === failure);
    else assert.equal((await pending).exitCode, mode === "success" ? 0 : 1, diagnostic);
    assert.ok(injected);
    if (mode === "success") inspect(await readFuseFile(backing, "/source.odt"), input, ["dash", "dot"]);
    else assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
