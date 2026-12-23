import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/docx-odt-rotated-margins/margins.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
// Original document XML and media, with unused package parts removed. Margins
// recorded from @matbee/libreoffice-converter 2.7.2 ODT, rounded to Writer twips.
// The 48x24 controls record -90: 0.1665in on each side; +90/+270: 0in.
const source = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-odt-rotated-margins/${name}.docx`, import.meta.url)));
function inspect(output: Uint8Array, input: Uint8Array, margins: readonly number[]) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "anchor-type"), "as-char");
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"));
  const properties = style?.children.find(node => node.localName === "graphic-properties");
  assert.ok(properties);
  assert.deepEqual(["left", "top", "right", "bottom"].map(side => Number(attr(properties, `margin-${side}`)?.slice(0, -2))), margins);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  const inputNodes = [...elements(parseXml(decode(readZipArchiveEntries(input).get("word/document.xml")), {retainContent: true}))];
  const inputText = inputNodes.filter(node => node.localName === "t").flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join("");
  assert.equal(text(nodes[0]!), inputText);
  return {frame, style: style!, properties};
}
for (const {name, margins} of cases) it(`adjusts rotated inline picture margins to Writer bounds (${name})`, async () => {
  const input = await source(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, margins);
  assert.deepEqual(input, original);
});
it("retains Writer image geometry when a half-turn and vertical reflection cancel", async () => {
  const input = await source("180-72x36-flip-v"), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {frame, style, properties} = inspect(files.get("/source.odt")!, input, [9.05, 0, 9.05, 0]);
  assert.equal(attr(frame, "transform"), undefined);
  assert.equal(attr(frame, "width"), "72pt");
  assert.equal(attr(frame, "height"), "36pt");
  assert.equal(attr(style, "parent-style-name"), "Graphics");
  assert.equal(attr(properties, "mirror"), "horizontal");
});
for (const name of ["crop-flip-h-rot90", "180-72x36-flip-v", "-90-48x24-zero"]) for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps rotated-image-margin ODT IO bounded and publication atomic (${name}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await source(name), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:margin-left=')) {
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
      inspect(await readFuseFile(backing, "/source.odt"), input, cases.find(item => item.name === name)!.margins);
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
