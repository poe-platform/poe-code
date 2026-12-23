import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-paragraph-background-layer/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-paragraph-background-layer/${name}.docx`, import.meta.url)));

function inspect(output: Uint8Array, input: Uint8Array, name: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = (part: string) => [...elements(parseXml(decode(parts.get(part)), {retainContent: true}))];
  const set = nodes("settings.xml").find(node => node.localName === "config-item-set" && attr(node, "name") === "ooo:configuration-settings")!;
  const items = set.children.filter(node => attr(node, "name") === "BackgroundParaOverDrawings");
  assert.equal(items.length, 1);
  assert.equal(attr(items[0]!, "type"), "boolean");
  assert.equal(items[0]!.text, "true");
  assert.equal(nodes("META-INF/manifest.xml").filter(node => attr(node, "full-path") === "settings.xml" && attr(node, "media-type") === "text/xml").length, 1);
  const content = nodes("content.xml"), styles = [...content, ...nodes("styles.xml")];
  const paragraphs = content.filter(node => node.localName === "p");
  assert.equal(paragraphs.length, 1);
  const text = (node: XmlElement): string => node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1)) : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  assert.equal(text(paragraphs[0]!), "Page 1");
  const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraphs[0]!, "style-name"))!;
  const properties = style.children.find(node => node.localName === "paragraph-properties")!;
  assert.equal(attr(properties, "background-color"), name.endsWith("yellow") ? "#ffff00" : undefined);
  assert.equal(attr(properties, "margin-top"), "0pt");
  assert.equal(attr(properties, "margin-bottom"), "0pt");
  const frames = content.filter(node => node.localName === "frame");
  assert.equal(frames.length, name.startsWith("none") ? 0 : 1);
  for (const frame of frames) {
    for (const [key, value] of Object.entries({"anchor-type": "char", x: "96pt", y: "76pt", width: "48pt", height: "24pt"})) assert.equal(attr(frame, key), value);
    const graphic = styles.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!.children.find(node => node.localName === "graphic-properties")!;
    for (const [key, value] of Object.entries({wrap: "run-through", "run-through": name.startsWith("background") ? "background" : "foreground", "horizontal-rel": "page", "vertical-rel": "page"})) assert.equal(attr(graphic, key), value);
    const image = frame.children.find(node => node.localName === "image")!;
    assert.deepEqual(parts.get(attr(image, "href")!), readZipArchiveEntries(input).get("word/media/image1.png"));
  }
}

for (const sample of reference.controls) it(`retains recorded Word paragraph background layering: ${sample.name}`, async () => {
  const input = fixture(sample.name), original = input.slice(), files = new Map([["/source.docx", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, sample.name);
  assert.deepEqual(input, original);
});

it("keeps Word paragraph background layering without a DOCX settings part", async () => {
  const parts = readZipArchiveEntries(fixture("background-yellow"));
  parts.delete("word/settings.xml");
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, "background-yellow");
});

for (const value of [undefined, "false", "true"]) it(`preserves ODT source paragraph background setting ${value}`, async () => {
  const input = createStoredZipArchive({
    "content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Page 1</text:p></office:text></office:body></office:document-content>'),
    "settings.xml": encode(`<office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><office:settings><config:config-item-set config:name="ooo:configuration-settings"><config:config-item config:name="TabOverMargin" config:type="boolean">true</config:config-item>${value === undefined ? "" : `<config:config-item config:name="BackgroundParaOverDrawings" config:type="boolean">${value}</config:config-item>`}</config:config-item-set></office:settings></office:document-settings>`)
  });
  const files = new Map([["/source.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "--outdir", "/output", "/source.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(readZipArchiveEntries(files.get("/output/source.odt")!).get("settings.xml"), readZipArchiveEntries(input).get("settings.xml"));
  assert.deepEqual(files.get("/source.odt"), input);
});

it("does not add Word paragraph background compatibility to text input", async () => {
  const files = new Map([["/source.txt", encode("Page 1")]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.txt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(decode(readZipArchiveEntries(files.get("/source.odt")!).get("settings.xml")).includes("BackgroundParaOverDrawings"), false);
});

for (const mode of ["file", "command", "storage", "cancel storage", "output limit", "publish"] as const) it(`keeps paragraph background settings bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("background-yellow"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('config:name="BackgroundParaOverDrawings"')) {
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
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = await readFuseFile(backing, "/source.odt");
      inspect(output, input, "background-yellow");
      const files = new Map([["/source.docx", input]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(output, files.get("/source.odt"));
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached);
    assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
