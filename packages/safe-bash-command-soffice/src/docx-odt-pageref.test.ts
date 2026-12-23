import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/docx-odt-pageref/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-pageref/${id}.docx`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.odt"]);
    const output = await readFuseFile(fs, "/output/input.odt");
    return {output, nodes: [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))]};
  } finally {await fs.destroy();}
}

for (const expected of reference.cases) it(`preserves live body PAGEREF identity and cache (${expected.id})`, async () => {
  const {nodes, output} = await convert(fixture(expected.id));
  const fields = nodes.filter(node => node.localName === "bookmark-ref");
  assert.equal(fields.length, 1);
  assert.equal(fields[0]!.namespace, "urn:oasis:names:tc:opendocument:xmlns:text:1.0");
  assert.equal(attr(fields[0]!, "reference-format"), expected.format);
  assert.equal(attr(fields[0]!, "ref-name"), expected.target);
  assert.equal(fields[0]!.text, expected.sourceCache);
  const span = nodes.find(node => node.localName === "span" && node.children.includes(fields[0]!))!;
  assert.ok(span, "field formatting surrounds the complete cache");
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
  assert.equal(attr(style.children[0]!, "font-size"), "12pt");
  assert.equal(attr(style.children[0]!, "font-family"), "Arial");
  const target = nodes.find(node => node.localName === "p" && node.children.some(child => child.localName === "bookmark-start"))!;
  let text = "";
  const marks: {tag: string; name: string | undefined; offset: number}[] = [];
  function visit(node: XmlElement) {
    if (node.localName.startsWith("bookmark-")) marks.push({tag: node.localName, name: attr(node, "name"), offset: text.length});
    if (node.localName === "s") text += " ".repeat(Number(attr(node, "c") ?? 1));
    for (const part of node.content) {
      if (part.kind === "element") visit(part);
      else if (part.kind === "text") text += part.text;
    }
  }
  visit(target);
  assert.deepEqual(marks, [{tag: "bookmark-start", name: "Topic", offset: 14}, {tag: "bookmark-end", name: "Topic", offset: 27}]);
  // A live ODT field survives rereading without becoming a literal page number.
  const files = new Map([["/input.odt", output]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const body = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml"))))];
  assert.ok(body.some(node => node.localName === "instrText" && node.text.includes(`PAGEREF ${expected.target}`)));
});

function document(instruction: string, cache: string, complex = false) {
  const run = `<w:r><w:rPr><w:b/><w:color w:val="3466A3"/></w:rPr><w:t>${cache}</w:t></w:r>`;
  const field = complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run}<w:r><w:rPr><w:b/><w:color w:val="3466A3"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>` : `<w:fldSimple w:instr="${instruction}">${run}</w:fldSimple>`;
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${field}</w:p></w:body></w:document>`)});
}

for (const complex of [false, true]) it(`retains empty and chunked PAGEREF caches with quoted names and switches (${complex})`, async () => {
  for (const cache of ["", "é😀&amp;".repeat(4000)]) {
    const {nodes} = await convert(document(' PAGEREF &quot;A&amp;é&quot; \\h \\* MERGEFORMAT ', cache, complex));
    const fields = nodes.filter(node => node.localName === "bookmark-ref");
    assert.equal(fields.length, 1);
    assert.equal(attr(fields[0]!, "ref-name"), "A&é");
    assert.equal(fields[0]!.text, cache.replaceAll("&amp;", "&"));
    const span = nodes.find(node => node.localName === "span" && node.children.includes(fields[0]!))!;
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    assert.equal(attr(style.children[0]!, "font-weight"), "bold");
    assert.equal(attr(style.children[0]!, "color"), "#3466a3");
  }
});

it("keeps unsupported PAGEREF grammar opaque and REF TXT caches unchanged", async () => {
  for (const instruction of ["PAGEREF", "PAGEREF Topic \\p", `PAGEREF ${"a".repeat(257)}`]) {
    const {nodes} = await convert(document(instruction, "77"));
    assert.ok(!nodes.some(node => node.localName === "bookmark-ref"));
    assert.ok(nodes.some(node => node.localName === "span" && node.text === "77"));
  }
  const files = new Map([["/input.docx", document("REF Topic", "old cache")]]);
  assert.equal((await runSofficeCli(["--convert-to", "txt", "/input.docx"], files)).exitCode, 0);
  assert.equal(decode(files.get("/input.txt")).trim(), "old cache");
});

for (const mode of ["storage failure", "cancel field", "cancel publication", "output limit"] as const)
it(`preserves existing output and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("simple-target-later"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('<text:bookmark-ref text:reference-format="page"')) {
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
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.odt", saved);
    const pending = createSofficeCommand(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
