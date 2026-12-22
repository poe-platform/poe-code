import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-text-input/${id}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-text-input/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; kind: string; font: string; sha256: string; paragraphs: string[]; prompt: string;
    fields: {instruction: string; result: string; start: number}[]}[];
};
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.docx"]);
    return [...elements(parseXml(decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml"))))];
  } finally {await fs.destroy();}
}
function fields(paragraph: XmlElement) {
  const found: {instruction: string; result: string; start: number}[] = [];
  let text = "", field: typeof found[number] | undefined, separated = false;
  for (const node of elements(paragraph)) {
    assert.ok(node.localName !== "fldSimple" && attr(node, "fldLock") === undefined && attr(node, "dirty") === undefined);
    if (node.localName === "fldChar") {
      const kind = attr(node, "fldCharType");
      if (kind === "begin") {assert.equal(field, undefined); field = {instruction: "", result: "", start: text.length}; separated = false;}
      if (kind === "separate") {assert.ok(field); separated = true;}
      if (kind === "end") {assert.ok(field); assert.ok(separated); field.instruction = field.instruction.trim(); found.push(field); field = undefined;}
    }
    if (node.localName === "instrText") {assert.ok(field); field.instruction += node.text;}
    if (node.localName === "t") {text += node.text; if (field && separated) field.result += node.text;}
  }
  assert.equal(field, undefined);
  return found;
}
// Recorded WASM exports; quoted prompts have a documented oracle limitation.
for (const expected of reference.cases) it(`preserves editable text input (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const body = await convert(input), paragraphs = body.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  assert.deepEqual(fields(paragraphs[1]!), expected.fields.map(field => ({...field, instruction: expected.kind === "quoted-prompt" ? `FILLIN "${expected.prompt.replaceAll('"', '\\"')}"` : field.instruction.trim()})));
  for (const run of paragraphs[1]!.children.filter(node => node.localName === "r")) {
    const nodes = [...elements(run)];
    assert.equal(attr(nodes.find(node => node.localName === "rFonts")!, "ascii"), expected.font);
    assert.equal(attr(nodes.find(node => node.localName === "sz")!, "val"), "36");
    assert.equal(attr(nodes.find(node => node.localName === "color")!, "val"), "3466A3");
  }
});
function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`)});
}
it("streams prompts and cached answers without styles, preserving adjacent empty fields", async t => {
  const prompt = "a".repeat(2047) + '🚀 R&D <draft> "quoted" \\ '.repeat(500), answer = "Cached & ".repeat(3000);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const body = await convert(document(`Before <text:text-input text:description="${escape(prompt)}">${escape(answer)}</text:text-input><text:text-input/><text:text-input text:description="Second"></text:text-input> After`));
  assert.deepEqual(fields(body.find(node => node.localName === "p")!), [
    {instruction: `FILLIN "${prompt.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`, result: answer, start: 7},
    {instruction: 'FILLIN ""', result: "", start: 7 + answer.length},
    {instruction: 'FILLIN "Second"', result: "", start: 7 + answer.length}
  ]);
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("arial-prompt"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes(" FILLIN ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel field") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
