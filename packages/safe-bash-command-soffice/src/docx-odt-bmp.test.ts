import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ";
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
async function source(name: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/docx-odt-bmp/${name}.docx`, import.meta.url)));
}
function inspect(output: Uint8Array, input: Uint8Array, story: string) {
  const entries = readZipArchiveEntries(output);
  const image = [...readZipArchiveEntries(input)].find(([path]) => path.endsWith(".bmp"))![1];
  const pictures = [...entries].filter(([path]) => path.startsWith("Pictures/"));
  assert.equal(pictures.length, 1);
  const [path, bytes] = pictures[0]!;
  assert.ok(path.endsWith(".bmp"));
  assert.deepEqual(bytes, image);
  const manifest = [...elements(parseXml(decode(entries.get("META-INF/manifest.xml"))))];
  assert.equal(attr(manifest.find(node => attr(node, "full-path") === path)!, "media-type"), "image/bmp");
  const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  const owner = story === "body" ? content : [...elements(styles.find(node => node.localName === story)!)];
  const frames = owner.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  assert.equal([...content, ...styles].filter(node => node.localName === "frame").length, 1);
  assert.equal(attr(frames[0]!, "width"), "48pt");
  assert.equal(attr(frames[0]!, "height"), "24pt");
  assert.equal(attr(frames[0]!.children.find(node => node.localName === "image")!, "href"), path);
  const paragraphs = content.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(node => text(node)), ["Page 1", "Page 2"]);
  const pageTwoStyle = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraphs[1]!, "style-name"))!;
  assert.equal(attr(pageTwoStyle.children.find(node => node.localName === "paragraph-properties")!, "break-before"), "page");
}

for (const name of ["body", "header", "footer", "bottom-up", "top-down"]) it(`preserves an uncompressed 24-bit BMP in ODT (${name})`, async () => {
  const input = await source(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const bmp = [...readZipArchiveEntries(input)].find(([path]) => path.endsWith(".bmp"))![1];
  const header = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
  assert.equal(header.getUint16(28, true), 24);
  assert.equal(header.getUint32(30, true), 0);
  assert.equal(header.getInt32(18, true), name.endsWith("up") || name.endsWith("down") ? 79 : 80);
  assert.equal(header.getInt32(22, true), name === "top-down" ? -41 : name === "bottom-up" ? 41 : 40);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/output/source.odt")!, input, name === "header" || name === "footer" ? name : "body");
  assert.deepEqual(files.get("/source.docx"), original);
});

for (const mode of ["file", "command", "output limit", "cancel"] as const) it(`converts BMP pictures through public file APIs with atomic output (${mode})`, async t => {
  const input = await source("header"), saved = new TextEncoder().encode("previous ODT");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel BMP conversion");
  const scratch = new Set<unknown>();
  let reachedImage = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('<draw:image xlink:href="')) {
      reachedImage = true;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), input, "header");
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reachedImage);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
  } finally {await backing.destroy();}
});
