import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-ruby-notes/odt.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-ruby-notes/ruby-next-${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, reference: typeof references[number]) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = parseXml(decode(parts.get("styles.xml")));
  const notes = content.filter(node => node.localName === "note");
  assert.equal(notes.length, 1);
  const note = notes[0]!;
  assert.ok(attr(note, "id"));
  assert.equal(attr(note, "note-class"), reference.kind);
  assert.deepEqual(note.children.map(node => node.localName), ["note-citation", "note-body"]);
  assert.equal(text(note.children[0]!), reference.citation);
  assert.equal(text(note.children[1]!), reference.text);
  const body = content.find(node => node.localName === "text")!;
  assert.ok([...elements(body.children[0]!)].includes(note), "note stays attached to its body anchor");
  assert.equal(text(body.children[0]!), `Before ${reference.citation}${reference.text}after.`);
  assert.equal(text(body.children[1]!), "Second body paragraph.");
  const rubies = [...elements(note.children[1]!)].filter(node => node.localName === "ruby");
  assert.equal(content.filter(node => node.localName === "ruby").length, rubies.length);
  assert.deepEqual(rubies.map(ruby => {
    assert.deepEqual(ruby.children.map(node => node.localName), ["ruby-base", "ruby-text"]);
    const [base, annotation] = ruby.children;
    assert.equal(annotation!.children.length, 0, "annotation is literal character data");
    const named = styles.children.find(node => node.localName === "styles")!;
    const annotationStyle = named.children.find(node => attr(node, "name") === attr(annotation!, "style-name"));
    assert.ok(annotationStyle, "annotation uses a named character style");
    const annotationProperties = annotationStyle.children[0]!;
    const baseProperties = content.find(node => attr(node, "name") === attr(base!.children[0]!, "style-name"))!.children[0]!;
    assert.equal(attr(baseProperties, "font-family"), attr(annotationProperties, "font-family"));
    const rubyStyle = content.find(node => attr(node, "name") === attr(ruby, "style-name"))!;
    assert.equal(attr(rubyStyle, "family"), "ruby");
    return {
      base: text(base!), annotation: text(annotation!),
      alignment: attr(rubyStyle.children[0]!, "ruby-align"), position: attr(rubyStyle.children[0]!, "ruby-position"),
      baseSize: attr(baseProperties, "font-size"), annotationSize: attr(annotationProperties, "font-size"),
      fontFamily: attr(annotationProperties, "font-family")
    };
  }), reference.rubies);
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Reuse the identical PDF note inputs.
for (const reference of references) it(`preserves recorded ODT note ruby: ${reference.name}`, async () => {
  const input = fixture(reference.name), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, reference);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps note ruby bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const reference = references.find(value => value.name === "endnote-center")!;
  const input = fixture(reference.name), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, opened = 0, diagnostic = "";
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
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), reference);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

it("keeps synchronous ODT conversion explicitly unsupported without changing files", () => {
  const files = new Map([["/source.docx", fixture("footnote-center")], ["/source.odt", encode("previous ODT")]]);
  const original = new Map([...files].map(([name, bytes]) => [name, bytes.slice()]));
  const result = runSofficeCliSync(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ODT conversion requires the asynchronous runSofficeCli API"));
  assert.deepEqual(files, original);
});
