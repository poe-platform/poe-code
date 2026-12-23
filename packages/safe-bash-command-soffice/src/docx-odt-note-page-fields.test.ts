import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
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
function source(kind: string, encoding = "complex", field = "PAGE") {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-page-fields/${kind}-${encoding}.docx`, import.meta.url)));
  if (field === "PAGE") return input;
  const parts = readZipArchiveEntries(input), name = `word/${kind}s.xml`;
  parts.set(name, encode(decode(parts.get(name)).replaceAll("PAGE", field)));
  return createStoredZipArchive(Object.fromEntries(parts));
}
function inspect(output: Uint8Array, kind: string, field = "PAGE") {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const notes = nodes.filter(node => node.localName === "note");
  assert.equal(notes.length, 1);
  const note = notes[0]!;
  assert.equal(attr(note, "note-class"), kind);
  assert.ok(attr(note, "id"));
  assert.equal(note.children[0]!.localName, "note-citation");
  assert.equal(note.children[0]!.text, "1");
  const body = note.children.find(node => node.localName === "note-body")!;
  const fields = [...elements(body)].filter(node => node.localName === "page-number" || node.localName === "page-count");
  assert.equal(fields.length, 1, `${field} must remain live inside its owning note`);
  assert.equal(fields[0]!.localName, field === "PAGE" ? "page-number" : "page-count");
  assert.equal(attr(fields[0]!, "select-page"), field === "PAGE" ? "current" : undefined);
  assert.equal(attr(fields[0]!, "fixed"), undefined);
  assert.equal(text(body), " Note before 1 Note after");
  assert.ok(![...elements(body)].some(node => node.text.includes("99")), "discard stale field result");
}

function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return (node.content ?? []).map(child => child.kind === "element" ? text(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}
function noteSource(kind: string, content: string) {
  const parts = readZipArchiveEntries(source(kind));
  parts.set(`word/${kind}s.xml`, encode(`<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${content}</w:p></w:${kind}></w:${kind}s>`));
  return createStoredZipArchive(Object.fromEntries(parts));
}

// Reduced from the supplied three-page documents; unused styles/parts removed.
// LibreOffice WASM 2.7.2 exports a live current-page field for all four inputs.
// Its note PAGE values change from 2/3 to 3/4 after inserting a first page;
// NUMPAGES changes from 3 to 4 in either kind, independently of note placement.
for (const kind of ["footnote", "endnote"]) for (const encoding of ["simple", "complex"]) for (const field of ["PAGE", "NUMPAGES"]) {
  it(`exports a live ${encoding} ${field} in its ${kind}`, async () => {
    const input = source(kind, encoding, field), saved = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, kind, field);
    assert.deepEqual(files.get("/source.docx"), saved);
  });
}

for (const route of ["file", "command"] as const) it(`exports note NUMPAGES through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = source("footnote", "complex", "NUMPAGES");
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const args = ["--convert-to", "odt:writer8", "/source.docx"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    inspect(await readFuseFile(fs, "/source.odt"), "footnote", "NUMPAGES");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

for (const instruction of ["PAGE", "NUMPAGES"]) for (const complex of [false, true]) it(`keeps note ${instruction} field styles, order and static text (${complex ? "complex" : "simple"})`, async () => {
  const run = (value: string, styled = false) => `<w:r>${styled ? '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="28"/><w:b/><w:i/><w:color w:val="123456"/></w:rPr>' : ""}${value}</w:r>`;
  const field = complex ? run('<w:fldChar w:fldCharType="begin"/>') + run(`<w:instrText> ${instruction.slice(0, 2)}</w:instrText>`) + run(`<w:instrText>${instruction.slice(2)} \\* ROMAN </w:instrText>`) + run('<w:fldChar w:fldCharType="separate"/>') + run('<w:t>9</w:t>', true) + run('<w:t>9</w:t>') + run('<w:fldChar w:fldCharType="end"/>')
    : `<w:fldSimple w:instr="${instruction} \\* ROMAN">${run('<w:t>9</w:t>', true)}${run('<w:t>9</w:t>')}</w:fldSimple>`;
  const input = noteSource("footnote", run('<w:t>Before</w:t>') + field + run('<w:t>After Literal 99</w:t>'));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  const body = nodes.find(node => node.localName === "note-body")!;
  assert.equal(text(body), "Before1After Literal 99");
  const fields = [...elements(body)].filter(node => node.localName === (instruction === "PAGE" ? "page-number" : "page-count"));
  assert.equal(fields.length, 1);
  assert.equal(attr(fields[0]!, "num-format"), "I");
  const span = nodes.find(node => node.children.includes(fields[0]!))!;
  const properties = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!.children[0]!;
  assert.equal(attr(properties, "font-size"), "14pt");
  assert.equal(attr(properties, "font-weight"), "bold");
  assert.equal(attr(properties, "font-style"), "italic");
  assert.equal(attr(properties, "color"), "#123456");
  assert.equal(attr(properties, "font-family"), "Arial");
});

it("retains adjacent PAGE and NUMPAGES fields without cached results", async () => {
  const input = noteSource("endnote", '<w:fldSimple w:instr="PAGE"/><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>NUMPAGES</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:fldSimple w:instr="NUMPAGES"/>');
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml"))))];
  const body = nodes.find(node => node.localName === "note-body")!;
  assert.deepEqual([...elements(body)].filter(node => node.localName === "page-number" || node.localName === "page-count").map(node => node.localName), ["page-number", "page-count", "page-count"]);
});

for (const content of [
  '<w:fldSimple w:instr="DATE"><w:r><w:t>99</w:t></w:r></w:fldSimple>',
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>DATE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>99</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>',
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r>',
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${"P".repeat(257)}</w:instrText></w:r>`,
  '<w:fldSimple w:instr="PAGE"><w:fldSimple w:instr="PAGE"/></w:fldSimple>'
]) it("rejects unsupported or malformed note fields atomically", async () => {
  const input = noteSource("footnote", content), saved = encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("DOCX footnote field"), result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  assert.deepEqual(files.get("/source.odt"), saved);
});

for (const mode of ["storage", "input limit", "output limit", "cancel publication"] as const) it(`keeps note NUMPAGES output atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const input = source("footnote", "complex", "NUMPAGES"), saved = encode("previous ODT");
  let diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('<text:page-count>')) {
      reached = true;
      if (mode === "storage") throw failure;
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
    else await assert.rejects(pending, error => mode === "cancel publication" ? error === failure : error instanceof RangeError);
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
