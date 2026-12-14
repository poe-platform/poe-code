import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const source = async (variant: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-odt-blank-height/picture-blank-height-${variant}.docx`, import.meta.url)));
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.ok(parts.has("settings.xml"), "DOCX compatibility must survive ODT export");
  const xml = decode(parts.get("settings.xml"));
  const settings = [...elements(parseXml(xml, {retainContent: true}))];
  assert.ok(xml.includes('xmlns:ooo="http://openoffice.org/2004/office"'));
  assert.ok(settings.some(node => node.localName === "config-item-set" && attr(node, "name") === "ooo:configuration-settings"));
  for (const [name, value] of [["IgnoreTabsAndBlanksForLineCalculation", true], ["AddExternalLeading", true], ["PropLineSpacingShrinksFirstLine", true]] as const) {
    const items = settings.filter(node => node.localName === "config-item" && attr(node, "name") === name);
    assert.equal(items.length, 1, name);
    assert.equal(attr(items[0]!, "type"), "boolean");
    assert.equal(text(items[0]!), String(value));
  }
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  assert.ok(manifest.some(node => attr(node, "full-path") === "settings.xml" && attr(node, "media-type") === "text/xml"));
}

// Recorded @matbee/libreoffice-converter 2.7.2 controls: the flag alone
// removes blank descent (After baseline 135.50pt -> 133.05pt), while NBSP
// and real text retain their descent. All eight corrected full-page renders
// match reference pixels, glyph positions and page dimensions at 288 DPI.
// Fixtures omit unused named/latent styles from those recorded inputs.
for (const variant of ["space", "spaces", "en-space", "em-space", "four-em", "large-space", "nbsp", "letter"])
it(`retains Word blank-height compatibility and authored content (${variant})`, async () => {
  const input = await source(variant), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  inspect(output);
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const expected = {space: " ", spaces: "   ", "en-space": "\u2002", "em-space": "\u2003", "four-em": "\u2005", "large-space": " ", nbsp: "\u00a0", letter: "x"}[variant]!;
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), ["Before", expected, "After"]);
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 2);
  const media = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("word/media/")).map(([, bytes]) => bytes);
  for (const frame of frames) {
    assert.equal(attr(frame, "anchor-type"), "as-char");
    const image = frame.children.find(node => node.localName === "image")!;
    assert.ok(media.some(bytes => Buffer.from(bytes).equals(Buffer.from(parts.get(attr(image, "href")!)!))));
  }
  assert.deepEqual(input, original);
});

it("creates Word compatibility settings even without a source settings part", async () => {
  const parts = readZipArchiveEntries(await source("space"));
  parts.delete("word/settings.xml");
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!);
});

it("keeps ODT-to-DOCX export settings unchanged", async () => {
  const files = new Map([["/source.odt", createStoredZipArchive({"content.xml": encode('<office:document-content><office:body><office:text><text:p>Before After</text:p></office:text></office:body></office:document-content>')})]]);
  const result = await runSofficeCli(["--convert-to", "docx", "--outdir", "/output", "/source.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(decode(readZipArchiveEntries(files.get("/output/source.docx")!).get("word/settings.xml")).includes("IgnoreTabsAndBlanksForLineCalculation"), false);
});

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps blank-height compatibility export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await source("space"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('config:name="IgnoreTabsAndBlanksForLineCalculation"')) {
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
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"));
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached);
    assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
