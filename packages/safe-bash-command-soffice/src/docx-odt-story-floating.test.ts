import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {DocxStoryContent, renderDocxStory} from "./docx-stories.js";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const fixture = (kind: string, mode = "anchor0") => new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-floating/story-floating-${kind}-${mode}.docx`, import.meta.url)));
function inspect(output: Uint8Array) {
  const entries = readZipArchiveEntries(output);
  return {entries, styles: [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))], content: [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))]};
}

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2):
// Fixtures omit unused named/latent styles from the recorded two-page documents.
// both behindDoc values paint the same 48x24pt image at x=96 on both pages;
// y=35.95 (header), 743.95 (footer). Editable char anchors use y=36/744pt,
// page relations, background run-through and the Graphics parent identity.
it("bounds floating story descriptors without charging text line space", () => {
  const story = new DocxStoryContent<number>(432, 792);
  story.add("Before\tAfter");
  const baseline = renderDocxStory(story.parts, 432, 792, 1, 2);
  for (let index = 0; index < 1024; index++) story.addImage(index, 48, 24, undefined, undefined, undefined, {x: 96, y: 744, behindText: true});
  assert.deepEqual(renderDocxStory(story.parts, 432, 792, 1, 2), baseline);
  assert.throws(() => story.addImage(1025, 48, 24, undefined, undefined, undefined, {x: 96, y: 744}), {message: "DOCX header/footer floating picture limit exceeded"});
});
for (const kind of ["header", "footer"]) for (const mode of ["anchor0", "anchor1", "inline", "none"]) it(`retains ${kind} ${mode} picture placement in its repeating ODT master page`, async () => {
  const input = fixture(kind, mode), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const {entries, styles, content} = inspect(files.get("/source.odt")!);
  const master = styles.find(node => node.localName === "master-page");
  assert.ok(master);
  const story = master.children.find(node => node.localName === kind);
  assert.ok(story);
  const frames = [...elements(story)].filter(node => node.localName === "frame");
  assert.equal(frames.length, mode === "none" ? 0 : 1);
  assert.equal(content.filter(node => node.localName === "frame").length, 0);
  assert.ok(content.some(node => text(node) === "Page 1"));
  assert.ok(content.some(node => text(node) === "Page 2"));
  assert.ok([...elements(story)].some(node => text(node) === `${kind === "header" ? "Header" : "Footer"} text`));
  if (mode === "none") return;
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
  const image = frame.children.find(node => node.localName === "image")!;
  const source = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), source);
  const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  assert.equal(attr(style, "parent-style-name"), "Graphics");
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  assert.equal(attr(frame, "anchor-type"), mode === "inline" ? "as-char" : "char");
  if (mode === "inline") return;
  assert.equal(attr(frame, "x"), "96pt"); assert.equal(attr(frame, "y"), kind === "header" ? "36pt" : "744pt");
  for (const [name, value] of Object.entries({"horizontal-rel": "page", "vertical-rel": "page", "horizontal-pos": "from-left", "vertical-pos": "from-top", wrap: "run-through", "run-through": "background"})) assert.equal(attr(properties, name), value);
  const control = new Map([["/source.docx", fixture(kind, "none")]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/source.docx"], control)).exitCode, 0);
  const layout = (nodes: XmlElement[]) => nodes.filter(node => ["page-layout-properties", "header-footer-properties"].includes(node.localName));
  assert.deepEqual(layout(styles), layout(inspect(control.get("/source.odt")!).styles), "floating pictures do not expand the story or move body text");
});

for (const route of ["file", "command"] as const) it(`publishes floating story frames through ${route} with bounded chunks and cleanup`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("footer", "anchor1");
  await writeFuseFile(fs, "/source.docx", input);
  await writeFuseFile(fs, "/source.odt", encode("previous"));
  let chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => target.publish!(args[0], args[1], (async function* () {
      for await (const bytes of args[2]) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}
    })(), args[3]);
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  const args = ["--headless", "--convert-to", "odt", "/source.docx"], stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0); assert.ok(chunks);
  assert.equal(inspect(await readFuseFile(fs, "/source.odt")).styles.filter(node => node.localName === "frame").length, 1);
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

for (const [before, after] of [
  ['relativeFrom="page"', 'relativeFrom="margin"'], ['<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>'],
  ['<wp:posOffset>1219200</wp:posOffset>', '<wp:align>center</wp:align>'], ['<a:xfrm>', '<a:xfrm rot="60000">'],
  ['<a:fillRect/>', '<a:fillRect l="100"/>'], ['<a:xfrm>', '<a:effectLst><a:outerShdw/></a:effectLst><a:xfrm>'],
  ['prst="rect"', 'prst="ellipse"'], ['<wp:posOffset>1219200</wp:posOffset>', '<wp:posOffset>1.5</wp:posOffset>']
] as const) it(`rejects unsupported story placement/effect ${after}`, async () => {
  const parts = readZipArchiveEntries(fixture("header")), path = "word/audit-header.xml";
  assert.ok(decode(parts.get(path)).includes(before));
  parts.set(path, encode(decode(parts.get(path)).replace(before, after)));
  const previous = encode("previous"), files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(parts))], ["/source.odt", previous]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("Unsupported DOCX"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), previous);
});

for (const mode of ["write", "cancel", "budget"] as const) it(`keeps floating story input/output intact on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("header"), previous = encode("previous");
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", previous);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => target.publish!(args[0], args[1], (async function* () {
      for await (const bytes of args[2]) {if (mode === "write") throw failure; if (mode === "cancel") controller.abort(failure); yield bytes;}
    })(), args[3]);
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}}), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/source.odt"), previous); assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});
