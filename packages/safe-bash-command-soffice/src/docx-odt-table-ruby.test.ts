import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-table-ruby/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-table-ruby/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, reference: typeof references[number]) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const body = content.find(node => node.localName === "body")!.children[0]!;
  assert.deepEqual(body.children.map(node => node.localName), ["table", "p"]);
  assert.equal(text(body.children[1]!), "Body marker.");
  assert.equal(content.filter(node => node.localName === "table").length, 1);
  const cells = content.filter(node => node.localName === "table-cell");
  assert.equal(cells.length, 1);
  const paragraph = cells[0]!.children[0]!;
  assert.equal(paragraph.localName, "p");
  assert.equal(text(paragraph), reference.annotation ? "Before Basehint after" : "Before Base after");
  const rubies = content.filter(node => node.localName === "ruby");
  assert.equal(rubies.length, reference.annotation ? 1 : 0);
  if (!reference.annotation) return;
  const ruby = rubies[0]!;
  assert.ok(paragraph.children.includes(ruby), "ruby must remain in its table-cell paragraph");
  assert.deepEqual(ruby.children.map(node => node.localName), ["ruby-base", "ruby-text"]);
  assert.equal(text(ruby.children[0]!), reference.base);
  assert.equal(text(ruby.children[1]!), reference.annotation);
  const rubyStyle = content.find(node => attr(node, "name") === attr(ruby, "style-name"))!.children[0]!;
  assert.equal(attr(rubyStyle, "ruby-align"), reference.alignment);
  assert.equal(attr(rubyStyle, "ruby-position"), reference.position);
  const annotationStyle = styles.find(node => attr(node, "name") === attr(ruby.children[1]!, "style-name"));
  assert.ok(annotationStyle, "annotation must use a named character style");
  assert.equal(attr(annotationStyle.children[0]!, "font-size"), reference.annotationSize);
  assert.equal(attr(annotationStyle.children[0]!, "font-family"), "Arial");
  const base = ruby.children[0]!.children[0]!;
  const baseStyle = content.find(node => attr(node, "name") === attr(base, "style-name"))!.children[0]!;
  assert.equal(attr(baseStyle, "font-size"), "12pt");
  assert.equal(attr(baseStyle, "font-family"), "Arial");
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM table exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; exact inputs and compact ODT properties.
for (const reference of references) it(`preserves table-cell ruby in ODT: ${reference.name}`, async () => {
  const input = fixture(reference.name), original = input.slice(), files = new Map([["/source.docx", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, reference);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps table ruby export bounded and atomic: ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("center"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:ruby-align="center"')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), references[0]!);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

it("keeps synchronous ODT export explicitly unsupported without modifying files", () => {
  const input = fixture("center"), original = input.slice(), saved = encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ODT"));
  assert.deepEqual(files.get("/source.docx"), original);
  assert.deepEqual(files.get("/source.odt"), saved);
});
