import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-background/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function setting(parts: Map<string, Uint8Array>) {
  if (!parts.has("settings.xml")) return undefined;
  const nodes = [...elements(parseXml(decode(parts.get("settings.xml")), {retainContent: true}))];
  const items = nodes.filter(node => node.localName === "config-item" && attr(node, "name") === "PaintHellOverHeaderFooter");
  assert.ok(items.length <= 1);
  if (!items.length) return undefined;
  assert.equal(attr(items[0]!, "type"), "boolean");
  return text(items[0]!);
}
function inspect(output: Uint8Array, input: Uint8Array, story: string, layer: string) {
  const parts = readZipArchiveEntries(output);
  assert.equal(setting(parts), "true");
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  assert.ok(manifest.some(node => attr(node, "full-path") === "settings.xml" && attr(node, "media-type") === "text/xml"));
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  assert.equal(text(content.find(node => node.localName === "body")!), "Page 1");
  assert.equal(text(styles.find(node => node.localName === story)!), story === "header" ? "Header text" : "Footer text");
  const frames = content.filter(node => node.localName === "frame");
  assert.equal(frames.length, layer === "none" ? 0 : 1);
  assert.equal([...parts.keys()].filter(path => path.startsWith("Pictures/")).length, frames.length);
  for (const frame of frames) {
    assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
    assert.equal(attr(frame, "x"), "96pt"); assert.equal(attr(frame, "y"), story === "header" ? "36pt" : "744pt");
    const properties = content.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!.children.find(node => node.localName === "graphic-properties")!;
    assert.equal(attr(properties, "run-through"), layer);
    assert.equal(attr(properties, "horizontal-rel"), "page"); assert.equal(attr(properties, "vertical-rel"), "page");
    const image = frame.children.find(node => node.localName === "image")!;
    const source = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
    assert.deepEqual(parts.get(attr(image, "href")!), source);
  }
}

// Unused Word style definitions are removed from the fixtures; body/story XML,
// explicit Arial 12 formatting, pictures, and page geometry are retained.
// Recorded @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM 24.8): all six
// exports set PaintHellOverHeaderFooter=true. Adding only this setting repaired
// 764 header / 701 footer background pixels at 144 dpi; all four controls stayed
// pixel-exact. Disabling it in reference ODTs reproduced both original defects.
for (const story of ["header", "footer"]) for (const layer of ["none", "foreground", "background"])
it(`preserves Word ${story} overlap ordering with ${layer} pictures`, async () => {
  const input = fixture(`${story}-${layer}`), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, story, layer);
  assert.deepEqual(input, original);
});

it("keeps header background output identical through file and command routes", async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("header-background"), original = input.slice();
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...io})).exitCode, 0);
    const output = await readFuseFile(fs, "/source.odt");
    inspect(output, input, "header", "background");
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), output);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
  } finally {await fs.destroy();}
});

for (const value of [undefined, "false", "true", "0", "1"])
it(`preserves ODT source background ordering (${value}) even with Word-like tab settings`, async () => {
  const input = createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Original text</text:p></office:text></office:body></office:document-content>'),
    "settings.xml": encode(`<office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><office:settings><config:config-item-set config:name="ooo:configuration-settings"><config:config-item config:name="TabOverMargin" config:type="boolean">true</config:config-item>${value === undefined ? "" : `<config:config-item config:name="PaintHellOverHeaderFooter" config:type="boolean">${value}</config:config-item>`}</config:config-item-set></office:settings></office:document-settings>`)
  });
  const original = input.slice(), files = new Map([["/source.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "--outdir", "/output", "/source.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(setting(readZipArchiveEntries(files.get("/output/source.odt")!)), value);
  assert.deepEqual(input, original);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps story-background ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("footer-background"), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('PaintHellOverHeaderFooter')) {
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
      inspect(await readFuseFile(backing, "/source.odt"), input, "footer", "background");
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
