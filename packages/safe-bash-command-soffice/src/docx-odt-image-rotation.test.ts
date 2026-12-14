import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const source = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/${["rotate180", "rotate270", "rotate330"].includes(name) ? "docx-odt" : "docx"}-image-transform-${name}.docx`, import.meta.url)));
// Clockwise angles and occupied bounds recorded from Matbee LibreOffice 2.7.2.
const cases = [["plain", 0, 72, 36], ["rotate30", 30, 80.35, 67.2], ["rotate90", 90, 36, 72], ["rotate180", 180, 72, 36], ["rotate270", 270, 36, 72], ["rotate330", 330, 80.35, 67.2]] as const;
function inspect(output: Uint8Array, input: Uint8Array, degrees: number, width: number, height: number) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), degrees ? "25.41mm" : "72pt"); assert.equal(attr(frame, "height"), degrees ? "12.71mm" : "36pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  const graphic = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  // LibreOffice imports parentless automatic graphic styles as Draw shapes.
  // Rotated pictures need that path; unrotated pictures need Writer identity.
  assert.equal(attr(graphic, "family"), "graphic");
  assert.equal(attr(graphic, "parent-style-name"), degrees ? undefined : "Graphics");
  const named = [...elements(parseXml(decode(entries.get("styles.xml"))))].find(node => node.localName === "style" && attr(node, "name") === "Graphics")!;
  assert.equal(attr(named, "family"), "graphic");
  assert.equal(named.children.length, 0);
  const transform = attr(frame, "transform");
  if (degrees) {
    assert.ok(transform, "rotation must survive ODT export");
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"));
    const properties = style?.children.find(node => node.localName === "graphic-properties");
    assert.equal(properties && attr(properties, "mirror"), "none", "Writer must retain the rotated occupied bounds");
    const angle = Number(transform.split("(")[1]!.split(")")[0]);
    assert.ok(Math.abs(Math.sin(angle) - Math.sin(-degrees * Math.PI / 180)) < 1e-12);
    assert.ok(Math.abs(Math.cos(angle) - Math.cos(-degrees * Math.PI / 180)) < 1e-12);
    assert.ok(Math.abs(Math.abs(72 * Math.cos(angle)) + Math.abs(36 * Math.sin(angle)) - width) < 0.1);
    assert.ok(Math.abs(Math.abs(72 * Math.sin(angle)) + Math.abs(36 * Math.cos(angle)) - height) < 0.1);
  } else assert.equal(transform, undefined);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  const text = nodes.flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join("");
  assert.ok(text.includes("Before") && text.includes("After"));
}
for (const [name, degrees, width, height] of cases) it(`preserves editable ${name} image geometry in ODT`, async () => {
  const input = await source(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, degrees, width, height);
  assert.deepEqual(input, original);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps rotated ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await source("rotate30"), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('draw:transform=')) {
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
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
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
      inspect(await readFuseFile(backing, "/source.odt"), input, 30, 80.35, 67.2);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
