import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-story-rotation/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1)); return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}
const source = (story: string, mode: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-rotation/${story}-${mode}.docx`, import.meta.url)));
const points = (length: string) => Number(length.slice(0, -2)) * ({pt: 1, in: 72, mm: 72 / 25.4}[length.slice(-2)] ?? NaN);
function inspect(output: Uint8Array, input: Uint8Array, kind: string, mode: string) {
  const recorded = reference.cases.find(row => row.story === kind && row.mode === mode)!;
  const entries = readZipArchiveEntries(output);
  const nodes = ["styles.xml", "content.xml"].flatMap(name => [...elements(parseXml(decode(entries.get(name)), {retainContent: true}))]);
  const story = nodes.find(node => node.localName === kind)!;
  assert.ok(story);
  assert.equal(text(story), `${kind === "header" ? "Header" : "Footer"} textAfter`);
  const frames = [...elements(story)].filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  for (const dimension of ["width", "height"] as const)
    assert.ok(Math.abs(points(attr(frame, dimension)!) - points(recorded.frame[dimension])) < 0.03);
  assert.equal(attr(frame, "anchor-type"), "as-char");
  const transform = attr(frame, "transform");
  if (recorded.angle) {
    assert.ok(transform);
    assert.ok(transform.startsWith("rotate ("));
    const angle = Number(transform.slice(8, transform.indexOf(")")));
    assert.ok(Math.abs(angle + recorded.angle * Math.PI / 180) < 1e-12);
  } else assert.equal(transform, undefined);
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  assert.equal(attr(style, "parent-style-name"), recorded.angle ? undefined : "Graphics");
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  for (const [name, expected] of Object.entries(recorded.margins))
    assert.ok(Math.abs(points(attr(properties, name)!) - points(expected)) < 0.03, `${kind} ${mode} ${name}: ${attr(properties, name)} expected ${expected}`);
  assert.equal(attr(properties, "vertical-pos"), "top");
  assert.equal(attr(properties, "vertical-rel"), "baseline");
  if (recorded.angle) assert.equal(attr(properties, "mirror"), "none");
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

for (const rotation of ["", "NaN", "1.5", "2147483648", "-2147483649", "9".repeat(65)]) it(`rejects invalid story rotation atomically (${rotation})`, async () => {
  const entries = readZipArchiveEntries(source("header", "cw90")), path = "word/audit-header.xml";
  entries.set(path, encode(decode(entries.get(path)).replace('rot="5400000"', `rot="${rotation}"`)));
  const input = createStoredZipArchive(Object.fromEntries(entries)), saved = encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("DOCX image rotation"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
});
it("rejects a rotated story that exceeds the page height without replacing output", async () => {
  const entries = readZipArchiveEntries(source("header", "cw90")), path = "word/audit-header.xml";
  entries.set(path, encode(decode(entries.get(path)).replaceAll('cx="609600"', 'cx="10160000"')));
  const input = createStoredZipArchive(Object.fromEntries(entries)), saved = encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit on the page"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
});
for (const format of ["rtf"]) it(`keeps story rotation explicit outside ODT (${format})`, async () => {
  const input = source("header", "cw90"), saved = encode("previous output"), path = `/output/source.${format}`;
  const files = new Map([["/source.docx", input], [path, saved]]);
  const result = await runSofficeCli(["--convert-to", format, "--outdir", "/output", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX header/footer image placement or effect"), result.stderr);
  assert.deepEqual(files.get(path), saved);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps rotated story IO bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", "ccw90"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('draw:transform="rotate (')) {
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
      inspect(await readFuseFile(backing, "/source.odt"), input, "footer", "ccw90");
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
