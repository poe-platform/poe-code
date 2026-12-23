import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-bookmark-ref/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return {nodes, fields: nodes.filter(node => node.name === "text:bookmark-ref"), paragraphs: nodes.filter(node => node.name === "text:p").map(text)};
}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-bookmark-ref/${name}.docx`, import.meta.url)));

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// REF remains a live text:bookmark-ref, including missing targets. The original
// cache survives export; it is recalculated only on layout/reread, not here.
for (const expected of reference) it(`preserves the recorded live body reference: ${expected.name}`, async () => {
  const input = fixture(expected.name), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const {nodes, fields, paragraphs} = inspect(await readFuseFile(fs, "/output/input.odt"));
    assert.deepEqual(fields.map(node => Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value]))),
      [{"text:reference-format": "text", "text:ref-name": expected.target}]);
    assert.deepEqual(fields.map(text), [expected.cache]);
    assert.equal(fields[0]!.children.length, 0);
    const targetFirst = expected.name.endsWith("target-first");
    const expectedParagraphs = ["Reference: Old reference End.", "Before target Target phrase after target."];
    if (targetFirst) expectedParagraphs.reverse();
    assert.deepEqual(paragraphs, expectedParagraphs);
    const target = nodes.find(node => node.name === "text:p" && text(node).startsWith("Before target"))!;
    let offset = 0;
    const marks: [string, string | undefined, number][] = [];
    for (const part of target.content) {
      if (part.kind === "element") {
        if (["text:bookmark-start", "text:bookmark-end"].includes(part.name)) marks.push([part.name, attr(part, "text:name"), offset]);
        offset += text(part).length;
      } else if (part.kind === "text") offset += part.text.length;
    }
    assert.deepEqual(marks, [["text:bookmark-start", "Topic", 14], ["text:bookmark-end", "Topic", 27]]);
    const files = new Map([["/input.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.deepEqual(files.get("/input.txt"), encode("\ufeff" + expectedParagraphs.join("\n") + "\n"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.odt"]);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 5))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(5))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:b/><w:color w:val="008000"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}

for (const complex of [false, true]) it(`streams escaped, adjacent and empty bookmark references with closure formatting (${complex})`, async t => {
  const cache = '  R&D <old> "reference"\t🚀\nNext\r  ' + "é🚀".repeat(3000);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const input = document(run("Before ") + field('REF "A&é" \\* MERGEFORMAT', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), '<w:i/><w:color w:val="0000FF"/>'), complex)
    + field("REF Other", run("Second"), complex) + run(" After") + '</w:p><w:p>' + field("REF Empty", "", complex));
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, fields, paragraphs} = inspect(files.get("/input.odt")!);
  assert.deepEqual(fields.map(node => attr(node, "text:ref-name")), ["A&é", "Other", "Empty"]);
  assert.deepEqual(fields.map(text), [cache, "Second", ""]);
  assert.ok(fields.every(node => node.children.length === 0));
  assert.deepEqual(paragraphs, ["Before " + cache + "Second After", ""]);
  const span = nodes.find(node => node.children.includes(fields[0]!))!;
  assert.equal(span.name, "text:span");
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:color"), complex ? "#008000" : "#0000ff");
  assert.equal(attr(properties, complex ? "fo:font-weight" : "fo:font-style"), complex ? "bold" : "italic");
  assert.deepEqual(files.get("/input.docx"), input);
});

it("keeps unsupported and oversized REF instructions opaque", async () => {
  const instructions = ["REF", 'REF "Topic', "REF Topic extra", "REF Topic \\x", "REF Topic".padEnd(257)];
  const files = new Map([["/input.docx", document(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {fields, paragraphs} = inspect(files.get("/input.odt")!);
  assert.equal(fields.length, 0);
  assert.deepEqual(paragraphs, ["Cache".repeat(instructions.length * 2)]);
});

it("restores REF identity when the exported ODT is read back as DOCX", async () => {
  const files = new Map([["/input.docx", fixture("body-ref-simple-target-later")]]);
  const exported = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(exported.exitCode, 0, exported.stderr);
  const reread = await runSofficeCli(["--convert-to", "docx", "--outdir", "/reread", "/input.odt"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/reread/input.docx")!).get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text), [" REF Topic \\h "]);
  assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "Reference: Old reference End.Before target Target phrase after target.");
});

for (const mode of ["storage failure", "cancel field", "cancel publication", "output limit"] as const)
it(`keeps bookmark reference output atomic and releases scratch storage on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("body-ref-complex-target-later"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<text:bookmark-ref")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel field") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await backing.destroy();}
});
