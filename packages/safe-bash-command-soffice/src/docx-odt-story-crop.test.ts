import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-story-crop/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1)); return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}
const source = (story: string, mode: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-crop/${story}-${mode}.docx`, import.meta.url)));
const clips: Record<string, string | undefined> = {"crop-left": "rect(0pt, 0pt, 0pt, 15pt)", "crop-top": "rect(7.5pt, 0pt, 0pt, 0pt)", "crop-right": "rect(0pt, 15pt, 0pt, 0pt)", "crop-bottom": "rect(0pt, 0pt, 7.5pt, 0pt)"};
function inspect(output: Uint8Array, input: Uint8Array, kind: string, mode: string) {
  const entries = readZipArchiveEntries(output);
  const nodes = ["styles.xml", "content.xml"].flatMap(name => [...elements(parseXml(decode(entries.get(name)), {retainContent: true}))]);
  const story = nodes.find(node => node.localName === kind)!;
  assert.ok(story);
  assert.equal(text(story), `${kind === "header" ? "Header" : "Footer"} textAfter`);
  const frames = [...elements(story)].filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  const clip = attr(properties, "clip");
  assert.equal(clip, clips[mode]);
  // Writer records lengths rounded to inches; compare physical crop distances.
  const recorded = reference.cases.find(row => row.story === kind && row.mode === mode)!.clip!;
  const lengths = (value: string, unit: string) => value.slice(5, -1).split(", ").map(edge => Number(edge.slice(0, -unit.length)));
  const expected = lengths(recorded, "in");
  const actual = clip ? lengths(clip, "pt") : [0, 0, 0, 0];
  for (const [index, edge] of actual.entries()) assert.ok(Math.abs(edge - expected[index]! * 72) < 0.02);
  const image = frame.children.find(node => node.localName === "image")!;
  assert.deepEqual(entries.get(attr(image, "href")!), readZipArchiveEntries(input).get("word/media/image1.png"));
  const body = nodes.find(node => node.localName === "body")!;
  assert.equal(text(body), "Page 1Page 2");
  assert.ok(nodes.some(node => node.localName === "paragraph-properties" && attr(node, "break-before") === "page"));
  assert.ok(nodes.some(node => node.localName === "master-page" && node.children.includes(story)));
  for (const span of [...elements(story)].filter(node => node.localName === "span")) {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial"); assert.equal(attr(properties, "font-size"), "12pt");
  }
}
for (const row of reference.cases) it(`preserves editable ${row.story} ${row.mode} and original pixels`, async () => {
  const input = source(row.story, row.mode), original = input.slice(), files = new Map([["/source.docx", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), row.sha256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, row.story, row.mode);
  assert.deepEqual(input, original);
});

function unsupported(kind: string, replacement: string) {
  const entries = readZipArchiveEntries(source(kind, "plain")), path = `word/audit-${kind}.xml`;
  entries.set(path, encode(decode(entries.get(path)).replace("<a:stretch>", replacement + "<a:stretch>")));
  return createStoredZipArchive(Object.fromEntries(entries));
}
for (const kind of ["header", "footer"]) it(`rejects unsupported ${kind} image effects atomically`, async () => {
  for (const replacement of ['<a:srcRect l="100000"/>', '<a:srcRect t="60000" b="40000"/>', '<a:srcRect l="-25000"/>', '<a:srcRect l="invalid"/>', '<a:srcRect l="25000"/><a:srcRect/>', '<a:srcRect l="25000"/><a:tile/>', '<a:srcRect l="25000"/><a:fillRect r="1"/>', '<a:xfrm flipH="1"/>', '<a:xfrm flipV="1"/>', '<a:xfrm flipH="1" flipV="1"/>', '<wp:anchor/>']) {
    const input = unsupported(kind, replacement), saved = encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1, replacement);
    assert.ok(result.stderr.includes("Unsupported DOCX"), result.stderr);
    assert.deepEqual(files.get("/source.odt"), saved);
    assert.deepEqual(files.get("/source.docx"), input);
  }
});
for (const format of ["pdf", "rtf"]) it(`keeps story cropping explicit outside ODT (${format})`, async () => {
  const input = source("header", "crop-left"), saved = encode("previous output"), path = `/output/source.${format}`;
  const files = new Map([["/source.docx", input], [path, saved]]);
  const result = await runSofficeCli(["--convert-to", format, "--outdir", "/output", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX header/footer image placement or effect"), result.stderr);
  assert.deepEqual(files.get(path), saved);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps cropped story IO bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", "crop-bottom"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:clip="rect(')) {
      reached = true;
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
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); if (mode === "publish") throw failure; return backing.publish!(...args);}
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
      inspect(await readFuseFile(backing, "/source.odt"), input, "footer", "crop-bottom");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(`conversion failed: ${mode}`), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(reached);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
