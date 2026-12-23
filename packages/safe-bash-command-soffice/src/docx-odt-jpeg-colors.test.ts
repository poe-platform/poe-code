import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {decodeJpegImage, decodePngImage} from "@poe-code/image-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const replacement = (from: string, to = "B03050") => `<a:clrChange><a:clrFrom><a:srgbClr val="${from}"/></a:clrFrom><a:clrTo><a:srgbClr val="${to}"/></a:clrTo></a:clrChange>`;
function document(story: string, effect = replacement("404040")) {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-jpeg-colors/${story}.docx`, import.meta.url))));
  for (const [name, bytes] of entries) if (name.endsWith(".xml")) entries.set(name, encode(decode(bytes).replace(replacement("404040"), effect)));
  return createStoredZipArchive(Object.fromEntries(entries));
}
const jpeg = readZipArchiveEntries(document("body")).get("word/media/image1.jpeg")!;
const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
async function buffered(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  return files.get("/source.odt")!;
}

// Recorded with @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0:
// opaque RGB JPEG is 404040 on the left, C0C0C0 on the right. Replacement
// accepts channel differences <= 15 and emits RGB PNG, even for no-match effects.
function inspect(output: Uint8Array, story: string, expected: boolean | undefined) {
  const entries = readZipArchiveEntries(output);
  const roots = ["content.xml", "styles.xml"].map(name => parseXml(decode(entries.get(name))));
  const nodes = roots.flatMap(root => [...elements(root)]);
  const owner = story === "body" ? [...elements(roots[0]!)] : [...elements(nodes.find(node => node.localName === story)!)];
  const frames = owner.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  assert.equal(nodes.filter(node => node.localName === "frame").length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
  const path = attr(frame.children.find(node => node.localName === "image")!, "href")!;
  const bytes = entries.get(path)!, retained = expected === undefined;
  assert.ok(path.endsWith(retained ? ".jpg" : ".png"), path);
  const manifest = [...elements(parseXml(decode(entries.get("META-INF/manifest.xml"))))];
  assert.equal(attr(manifest.find(node => attr(node, "full-path") === path)!, "media-type"), retained ? "image/jpeg" : "image/png");
  if (retained) assert.equal(Buffer.compare(bytes, jpeg), 0, "plain and same-color pictures retain source JPEG bytes");
  const bitmap = retained ? decodeJpegImage(bytes) : decodePngImage(bytes);
  assert.equal(bitmap.width, 80); assert.equal(bitmap.height, 40); assert.equal(bitmap.hasAlpha, false);
  const rgba = Uint8Array.from({length: 80 * 40 * 4}, (_, offset) => {
    if (offset % 4 === 3) return 255;
    if (Math.floor(offset / 4) % 80 >= 40) return 192;
    return expected ? [176, 48, 80][offset % 4]! : 64;
  });
  assert.equal(Buffer.compare(bitmap.data, rgba), 0, "JPEG picture matches recorded RGBA pixels");
  return JSON.stringify(roots, (key, value: unknown) => key === "attributes" && Array.isArray(value)
    ? value.map(attribute => attribute.localName === "href" ? {...attribute, value: "picture"} : attribute) : value);
}
for (const story of ["body", "header", "footer"]) it(`bakes JPEG replacements with inclusive per-channel tolerance 15 in ODT ${story}`, async () => {
  const cases: [string, boolean | undefined][] = [["", undefined], [replacement("404040"), true], [replacement("4F4F4F"), true],
    [replacement("505050"), false], [replacement("00FF00"), false], [replacement("404040", "404040"), undefined]];
  if (story === "body") for (const from of ["4F4040", "504040", "404F40", "405040", "40404F", "404050"])
    cases.push([replacement(from), from.includes("4F")]);
  const control = inspect(await buffered(document(story, "")), story, undefined);
  for (const [effect, expected] of cases) {
    const actual = inspect(await buffered(document(story, effect)), story, expected);
    assert.equal(actual, control, "text, frame geometry, story ownership, metadata and styles stay intact");
  }
});

for (const mode of ["command", "file", "output limit", "cancel", "storage"] as const) it(`keeps JPEG color replacement bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document("header"), previous = encode("previous ODT"), failure = new Error(mode);
  const write = PagedStorage.prototype.write, scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (bytes[0] === 176 && bytes[1] === 48 && bytes[2] === 80 && bytes[3] === 255) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...params: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...params); scratch.add(entry.fh); return entry;},
    async release(...params: Parameters<typeof backing.release>) {scratch.delete(params[1]); return backing.release(...params);},
    async read(...params: Parameters<typeof backing.read>) {assert.ok(params[3] <= 16384); return backing.read(...params);},
    async write(...params: Parameters<NonNullable<typeof backing.write>>) {assert.ok(params[3].length <= 16384); return backing.write!(...params);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", previous);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(args), stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 8} : {}, ...io});
    if (mode === "command" || mode === "file") {
      assert.equal((await pending).exitCode, 0, diagnostic); inspect(await readFuseFile(backing, "/source.odt"), "header", true);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("storage"));}
      else await assert.rejects(async () => pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), previous);
    }
    assert.ok(reached); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
