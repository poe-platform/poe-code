import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-gif/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const source = (story: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-gif/${story}.docx`, import.meta.url)));
function inspect(output: Uint8Array, input: Uint8Array, story: string) {
  const recorded = reference.cases.find(row => row.story === story)!;
  const entries = readZipArchiveEntries(output);
  assert.equal(decode(entries.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(decode(entries.get(name)), {retainContent: true}))]);
  const owner = nodes.find(node => node.localName === story)!;
  assert.ok(owner);
  const frames = [...elements(owner)].filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  assert.equal(nodes.filter(node => node.localName === "frame").length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
  assert.ok(Math.abs(48 - recorded.widthInches * 72) < 0.02);
  assert.ok(Math.abs(24 - recorded.heightInches * 72) < 0.02);
  const path = attr(frame.children.find(node => node.localName === "image")!, "href")!;
  assert.ok(path.endsWith(`.${recorded.extension}`));
  const media = readZipArchiveEntries(input).get("word/media/image1.gif")!;
  assert.deepEqual(entries.get(path), media);
  const manifest = parseXml(decode(entries.get("META-INF/manifest.xml")));
  assert.equal(attr(manifest.children.find(node => attr(node, "full-path") === path)!, "media-type"), recorded.mediaType);
  assert.equal(text(nodes.find(node => node.localName === "body")!), "Page 1Page 2");
  assert.ok(nodes.some(node => node.localName === "paragraph-properties" && attr(node, "break-before") === "page"));
  if (story !== "body") {
    assert.equal(text(owner), `${story === "header" ? "Header" : "Footer"} textAfter`);
    assert.ok(nodes.some(node => node.localName === "master-page" && node.children.includes(owner)));
  }
}
for (const row of reference.cases) it(`preserves recorded static GIF bytes and ${row.story} ownership through the command`, async () => {
  const input = source(row.story), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), row.inputSha256);
  assert.equal(createHash("sha256").update(readZipArchiveEntries(input).get("word/media/image1.gif")!).digest("hex"), row.mediaSha256);
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    inspect(await readFuseFile(fs, "/output/source.odt"), input, row.story);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});
it("also preserves GIF89a pictures through the map API", async () => {
  const entries = readZipArchiveEntries(source("body")), media = entries.get("word/media/image1.gif")!;
  assert.equal(decode(media.subarray(0, 6)), "GIF87a");
  media.set(encode("GIF89a"));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, "body");
  assert.deepEqual(input, original);
});
for (const mode of ["file", "input limit", "output limit", "cancel", "publish"] as const) it(`keeps GIF output bounded and atomic (${mode})`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let diagnostic = "", published = false;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      published = true;
      if (mode === "cancel") controller.abort(failure);
      if (mode === "publish") throw failure;
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--headless", "--convert-to", "odt:writer8", "/source.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    if (mode === "file") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), input, "footer");
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.equal(published, mode === "file" || mode === "cancel" || mode === "publish");
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
it("rejects unrecognized GIF signatures without replacing existing output", async () => {
  const entries = readZipArchiveEntries(source("body")), media = entries.get("word/media/image1.gif")!;
  media.set(encode("GIF00a"));
  const input = createStoredZipArchive(Object.fromEntries(entries)), saved = encode("previous ODT");
  const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported ODT image"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
});
