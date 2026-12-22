import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-docx-inline-picture/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const source = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-inline-picture/inline.rtf", import.meta.url)));
const plain = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-inline-picture/plain.rtf", import.meta.url)));
const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.rtf"];
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attribute = (node: XmlElement, name: string) => node.attributes.find(item => item.localName === name)?.value;

function inspect(output: Uint8Array) {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("word/document.xml"))))];
  const relationships = entries.has("word/_rels/document.xml.rels")
    ? [...elements(parseXml(decode(entries.get("word/_rels/document.xml.rels"))))].filter(node => node.localName === "Relationship") : [];
  const imageLinks = relationships.filter(node => attribute(node, "Type")?.endsWith("/image"));
  const media = [...entries.keys()].filter(name => name.startsWith("word/media/"));
  const drawings = nodes.filter(node => node.localName === "drawing");
  assert.equal(drawings.length, media.length);
  assert.equal(imageLinks.length, media.length);
  assert.equal(new Set(imageLinks.map(node => attribute(node, "Id"))).size, imageLinks.length);
  const ids = new Set<string>();
  return nodes.filter(node => node.localName === "p").map(paragraph => {
    const content: (string | {width: number; height: number})[] = [];
    for (const node of elements(paragraph)) {
      if (node.localName === "t" && node.text) {
        const last = content.at(-1);
        if (typeof last === "string") content[content.length - 1] = last + node.text;
        else content.push(node.text);
      }
      if (node.localName !== "drawing") continue;
      const children = [...elements(node)], inline = children.find(node => node.localName === "inline");
      assert.ok(inline, "picture must be inline");
      const extent = children.find(node => node.localName === "extent")!;
      const blip = children.find(node => node.localName === "blip")!;
      const id = attribute(children.find(node => node.localName === "docPr")!, "id")!;
      assert.ok(!ids.has(id)); ids.add(id);
      const link = imageLinks.find(node => attribute(node, "Id") === attribute(blip, "embed"));
      assert.ok(link, "drawing must resolve to an attached media part");
      const target = attribute(link, "Target")!;
      const image = decodePngImage(entries.get(`word/${target}`)!);
      assert.equal(image.width, reference.pixels.width); assert.equal(image.height, reference.pixels.height);
      assert.equal(createHash("sha256").update(image.data.filter((_, index) => index % 4 !== 3)).digest("hex"), reference.pixels.rgbSHA256);
      assert.ok(image.data.every((value, index) => index % 4 !== 3 || value === 255));
      const types = [...elements(parseXml(decode(entries.get("[Content_Types].xml"))))];
      assert.ok(types.some(node => attribute(node, "Extension") === "png" && attribute(node, "ContentType") === "image/png"));
      content.push({width: Number(attribute(extent, "cx")) / 12700, height: Number(attribute(extent, "cy")) / 12700});
    }
    return content;
  });
}

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return inspect(route === "sync" || route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  } finally {await fs.destroy();}
}

// Recorded WASM DOCX content and media only; raster/layout parity is outside this fixture's scope.
for (const route of ["command", "sync", "file", "async"] as const) it(`retains the recorded inline PNG and paragraph ownership (${route})`, async () => {
  assert.equal(createHash("sha256").update(source).digest("hex"), reference.inputSHA256);
  assert.deepEqual(await convert(source, route), reference.paragraphs);
});

for (const route of ["command", "sync"] as const) {
  it(`leaves the no-picture paragraph control unchanged (${route})`, async () => {
    assert.deepEqual(await convert(plain, route), [["Before After."], ["RESET."]]);
  });
  it(`keeps adjacent pictures and picture-only paragraphs attached (${route})`, async () => {
    const text = decode(source), picture = text.slice(text.indexOf("{\\pict"), text.indexOf("} After.") + 1);
    const input = encode(text.replace("Before " + picture + " After.", picture + picture + "\\par " + picture));
    const image = {width: 48, height: 30};
    assert.deepEqual(await convert(input, route), [[image, image], [image], ["RESET."]]);
  });
}

for (const failure of ["output limit", "cancel media"] as const) it(`preserves input and prior output and releases storage on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel image media");
  const previous = encode("previous DOCX"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write;
  let canceled = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (failure === "cancel media" && decode(bytes).includes("word/media/")) {canceled = true; controller.abort(reason);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", source); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(args, {filesystem, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "output limit" ? error instanceof Error && error.message === "Output byte limit exceeded" : error === reason);
    if (failure === "cancel media") assert.ok(canceled);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), source); assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
