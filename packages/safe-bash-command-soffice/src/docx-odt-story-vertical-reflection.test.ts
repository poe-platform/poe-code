import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {return node.localName === "s" ? " " : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}
// Reduced original two-page DOCX fixtures; unused named Word styles are omitted.
const source = (kind: string, attributes = 'flipV="1"') => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-vertical-reflection/${kind}.docx`, import.meta.url)));
  if (attributes === 'flipV="1"') return input;
  const entries = readZipArchiveEntries(input), path = `word/audit-${kind}.xml`;
  entries.set(path, encode(decode(entries.get(path)).replace('flipV="1"', attributes)));
  return createStoredZipArchive(Object.fromEntries(entries));
};
// Recorded LibreOfficeDev 24.8.8.0.0 (@matbee/libreoffice-converter 2.7.2):
// vertical reflection is a half-turn plus horizontal mirroring; both flips cancel
// the mirror. The original bitmap remains editable. Rotated story pictures must
// paint in the foreground: the old body-helper diagnostic differed by 1 header
// pixel / 4 footer pixels per page where adjacent text overlapped the image edge.
// With foreground metadata, ODT rereads match both recorded pages pixel-exactly
// for header/footer × vertical/both flips (144 dpi), with unchanged image bytes.
function inspect(output: Uint8Array, input: Uint8Array, kind: string, vertical = true, horizontal = false) {
  const entries = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const story = styles.find(node => node.localName === kind)!;
  assert.ok(story);
  assert.equal(text(story), `${kind === "header" ? "Header" : "Footer"} textAfter`);
  const frames = [...elements(story)].filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  assert.equal(content.filter(node => node.localName === "frame").length, 0);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), vertical ? "16.94mm" : "48pt"); assert.equal(attr(frame, "height"), vertical ? "8.47mm" : "24pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "name"), "Picture 1");
  const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  assert.equal(attr(style, "family"), "graphic");
  assert.equal(attr(style, "parent-style-name"), vertical ? undefined : "Graphics");
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  for (const [name, value] of Object.entries({"margin-left": "0pt", "margin-right": "0pt", "margin-top": "0pt", "margin-bottom": "0pt", "vertical-pos": "top", "vertical-rel": "baseline"})) assert.equal(attr(properties, name), value, name);
  assert.equal(attr(properties, "mirror"), vertical !== horizontal ? "horizontal" : undefined);
  assert.equal(attr(frame, "transform"), vertical ? "rotate (-3.141592653589793) translate (48pt 24pt)" : undefined);
  if (vertical) assert.equal(attr(properties, "run-through"), "foreground");
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Page 1", "Page 2"]);
  assert.ok(content.some(node => attr(node, "break-before") === "page"));
  assert.equal(styles.filter(node => node.localName === "master-page").length, 1);
}
for (const kind of ["header", "footer"]) for (const [attributes, vertical, horizontal] of [
  ['flipV="1"', true, false], ['flipV="true"', true, false],
  ['flipV=" &#49; " flipH="false"', true, false], ['flipV="1" flipH="1"', true, true],
  ["", false, false], ['flipV="0" flipH="0" rot="0"', false, false], ['flipV="false"', false, false]
] as const) it(`retains ${kind} vertical reflection as editable ODT metadata (${attributes})`, async () => {
  const input = source(kind, attributes), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/output/source.odt")!, input, kind, vertical, horizontal);
  assert.deepEqual(input, original);
});
for (const [format, attributes] of [
  ["rtf", 'flipV="1"'],
  ["odt", 'flipV="1" rot="60000"'], ["odt", 'flipV="yes"'],
  ["odt", 'flipV=""'], ["odt", `flipV="${"1".repeat(100)}"`],
  ["odt", 'flipV="1"/><a:xfrm flipV="0"'],
  ["odt", 'flipV="1"/><a:srcRect l="25000"/><a:xfrm']
]) it(`rejects unsupported story reflection without replacing output (${format}, ${attributes!.slice(0, 40)})`, async () => {
  const input = source("header", attributes), saved = encode("previous output"), original = input.slice();
  const files = new Map([["/source.docx", input], [`/source.${format}`, saved]]);
  const result = await runSofficeCli(["--convert-to", format!, "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX"), result.stderr);
  assert.deepEqual(files.get(`/source.${format}`), saved);
  assert.deepEqual(input, original);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps reflected-story ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reflectionWritten = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:mirror="horizontal"')) {
      reflectionWritten = true;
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
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = await readFuseFile(backing, "/source.odt");
      inspect(output, input, "footer");
      const files = new Map([["/source.docx", input]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(output, files.get("/source.odt"));
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(reflectionWritten);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
