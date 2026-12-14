import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createSofficeCommand, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-title-field/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  return {parts, nodes, fields: nodes.filter(node => node.name === "text:title"), body: text(nodes.find(node => node.name === "office:text")!)};
}
async function convert(input: Uint8Array, from = "docx", to = "odt") {
  if (from === "odt") {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/source.odt", input);
      const result = await runSofficeFileCli(["--convert-to", to, "/source.odt"], {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), input);
      return await readFuseFile(fs, `/source.${to}`);
    } finally {await fs.destroy();}
  }
  const original = input.slice(), files = new Map([[`/source.${from}`, input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", to, `/source.${from}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(input, original);
  return files.get(`/source.${to}`)!;
}

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: TITLE and DOCPROPERTY Title
// export as text:title and reread the current dc:title, including stale caches.
for (const name of ["title-simple", "title-complex", "title-stale", "docproperty-simple", "docproperty-complex", "docproperty-stale", "literal-original", "literal-changed"])
it(`keeps the supplied ${name} linked only when authored as a field`, async () => {
  const {parts, fields, body} = inspect(await convert(fixture(name)));
  const literal = name.startsWith("literal");
  assert.equal(fields.length, literal ? 0 : 1);
  assert.equal(body, `Before ${name.endsWith("stale") ? "Stale Cache" : name === "literal-changed" ? "Changed Title" : "Original Title"} After`);
  if (!literal) assert.notEqual(attr(fields[0]!, "fixed"), "true");
  for (const title of ["Original Title", "Changed Title"]) {
    parts.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><office:meta><dc:title>${title}</dc:title></office:meta></office:document-meta>`));
    const pdf = PdfDocument.load(await convert(createStoredZipArchive(Object.fromEntries(parts)), "odt", "pdf"));
    assert.equal(pdf.getPage(0).extractText().replaceAll(" ", "").trim(), (literal ? body : `Before ${title} After`).replaceAll(" ", ""));
  }
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function document(body: string, title = "Changed Title") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    "docProps/core.xml": encode(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escape(title)}</dc:title></cp:coreProperties>`)
  });
}
function field(instruction: string, cache: string, complex = false, fixed = false) {
  const lock = fixed ? ' w:fldLock="true"' : "";
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"${lock}/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 3))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(3))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}"${lock}>${cache}</w:fldSimple>`;
}

for (const complex of [false, true]) it(`preserves title field ranges, split cache styles, and authored locks (${complex})`, async () => {
  const cached = run("Stale ", "<w:b/>") + run("Cache", '<w:i/><w:color w:val="125678"/>');
  const input = document(`<w:p>${run("Before ")}${field(' DOCPROPERTY "Title" \\* MERGEFORMAT ', cached, complex, true)}${field("title", run("Original Title"), complex)}${run(" literal TITLE ")}${field("DOCPROPERTY Category", run("Subject"), complex)}${run(" After")}</w:p>`);
  const output = await convert(input), {nodes, fields, body} = inspect(output);
  assert.equal(fields.length, 2);
  assert.deepEqual(fields.map(text), ["Stale Cache", "Original Title"]);
  assert.equal(attr(fields[0]!, "fixed"), "true");
  assert.notEqual(attr(fields[1]!, "fixed"), "true");
  assert.equal(body, "Before Stale CacheOriginal Title literal TITLE Subject After");
  assert.equal(fields[0]!.children.length, 0);
  assert.equal(fields[0]!.content.filter(part => part.kind === "text").map(part => part.text).join(""), "Stale Cache");
  const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
  const properties = nodes.find(node => node.name === "style:style" && attr(node, "name") === attr(span, "style-name"))!.children[0]!;
  assert.equal(attr(properties, "font-weight"), "normal");
  assert.equal(attr(properties, "font-style"), complex ? "normal" : "italic");
  assert.equal(attr(properties, "color") ?? "#000000", complex ? "#000000" : "#125678");
  const pdf = PdfDocument.load(await convert(output, "odt", "pdf"));
  assert.equal(pdf.getPage(0).extractText().replaceAll(" ", "").trim(), "BeforeStaleCacheChangedTitleliteralTITLESubjectAfter");
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps title fields bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const cache = "a".repeat(16383) + "🚀 R&D <draft> ".repeat(2);
  const input = document(`<w:p>${run("Before ")}${field("TITLE", run(cache), true)}${run(" After")}</w:p>`);
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:title>")) {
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
      assert.equal(diagnostic, "");
      const output = await readFuseFile(backing, "/source.odt"), {parts, fields, body} = inspect(output);
      assert.equal(fields.length, 1);
      assert.equal(text(fields[0]!), cache);
      assert.equal(body, `Before ${cache} After`);
      parts.set("meta.xml", encode(decode(parts.get("meta.xml")).replace("Changed Title", "New Title")));
      const edited = createStoredZipArchive(Object.fromEntries(parts));
      await writeFuseFile(backing, "/source.odt", edited);
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/source.odt"], {filesystem: fs, ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(PdfDocument.load(await readFuseFile(backing, "/source.pdf")).getPage(0).extractText().replaceAll(" ", "").trim(), "BeforeNewTitleAfter");
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), edited);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt", ...(mode === "file" || mode === "command" ? ["source.pdf"] : [])]);
  } finally {await backing.destroy();}
});
