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
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-editor-field/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  // Fixed presentation is imported from direct characters, not child elements.
  for (const field of nodes.filter(node => node.name === "text:creator" && attr(node, "fixed") === "true")) {
    assert.equal(field.content.filter(part => part.kind === "text").map(part => part.text).join(""), text(field));
    assert.equal(field.children.length, 0);
  }
  return {parts, nodes, fields: nodes.filter(node => node.name === "text:creator"), body: text(nodes.find(node => node.name === "office:text")!)};
}
async function convert(input: Uint8Array, from = "docx", to = "odt", mode: "async" | "file" | "command" = "async") {
  if (from === "odt" || mode !== "async") {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, `/source.${from}`, input);
      const args = ["--headless", "--convert-to", to, `/source.${from}`];
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
      const result = mode === "command"
        ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
        : await runSofficeFileCli(args, {filesystem: fs, ...io});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, `/source.${from}`), input);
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
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: LASTSAVEDBY and DOCPROPERTY LastSavedBy
// export as fixed and live text:creator respectively.
for (const mode of ["async", "file", "command"] as const)
for (const name of ["direct-simple", "direct-complex", "direct-stale", "property-simple", "property-complex", "property-stale", "literal-original", "literal-changed"])
it(`keeps the supplied ${name} linked only when authored as a field (${mode})`, async () => {
  const {parts, fields, body} = inspect(await convert(fixture(name), "docx", "odt", mode));
  const literal = name.startsWith("literal");
  assert.equal(fields.length, literal ? 0 : 1);
  assert.equal(body, `Before ${name.endsWith("stale") ? "Stale Cache" : name === "literal-changed" ? "Changed editor" : "Original editor"} After`);
  if (!literal) assert.equal(attr(fields[0]!, "fixed") === "true", name.startsWith("direct"));
  const metadata = decode(parts.get("meta.xml"));
  assert.ok(metadata.includes("<dc:creator>Original editor</dc:creator>"));
  // All entry points share the ODT reader; exercise its metadata refresh once.
  if (mode !== "async") return;
  for (const editor of ["Original editor", "Changed editor"]) {
    parts.set("meta.xml", encode(metadata.replace("<dc:creator>Original editor</dc:creator>", `<dc:creator>${editor}</dc:creator>`)));
    const pdf = PdfDocument.load(await convert(createStoredZipArchive(Object.fromEntries(parts)), "odt", "pdf"));
    assert.equal(pdf.getPage(0).extractText().replaceAll(" ", "").trim(), (literal || name.startsWith("direct") ? body : `Before ${editor} After`).replaceAll(" ", ""));
  }
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function document(body: string, editor = "Changed editor") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    "docProps/core.xml": encode(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"><dc:creator>Original author</dc:creator><cp:lastModifiedBy>${escape(editor)}</cp:lastModifiedBy><dcterms:modified>2025-01-02T03:04:05Z</dcterms:modified></cp:coreProperties>`)
  });
}
function field(instruction: string, cache: string, complex = false) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 3))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(3))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}

for (const complex of [false, true]) it(`preserves editor field ranges, split cache styles, and adjacent title fields (${complex})`, async () => {
  const cached = run("Stale ", "<w:b/>") + run("Cache", '<w:i/><w:color w:val="125678"/>');
  const input = document(`<w:p>${run("Before ")}${field(' DOCPROPERTY "lastsavedby" \\* MERGEFORMAT ', cached, complex)}${field("LASTSAVEDBY", run("Original editor"), complex)}${run(" literal LASTSAVEDBY ")}${field("DOCPROPERTY Title", run("Title"), complex)}${run(" After")}</w:p>`);
  const output = await convert(input), {nodes, fields, body} = inspect(output);
  assert.equal(fields.length, 2);
  assert.deepEqual(fields.map(text), ["Stale Cache", "Original editor"]);
  assert.notEqual(attr(fields[0]!, "fixed"), "true");
  assert.equal(attr(fields[1]!, "fixed"), "true");
  assert.equal(body, "Before Stale CacheOriginal editor literal LASTSAVEDBY Title After");
  const spans = [...elements(fields[0]!)].filter(node => node.name === "text:span");
  assert.equal(spans.length, 2);
  const properties = spans.map(span => nodes.find(node => node.name === "style:style" && attr(node, "name") === attr(span, "style-name"))!.children[0]!);
  assert.equal(attr(properties[0]!, "font-weight"), "bold");
  assert.equal(attr(properties[1]!, "font-style"), "italic");
  assert.equal(attr(properties[1]!, "color"), "#125678");
  const pdf = PdfDocument.load(await convert(output, "odt", "pdf"));
  assert.equal(pdf.getPage(0).extractText().replaceAll(" ", "").trim(), "BeforeChangededitorOriginaleditorliteralLASTSAVEDBYAfter");
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps editor fields bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const cache = "a".repeat(16383) + "🚀 R&D <draft> ".repeat(2);
  const input = document(`<w:p>${run("Before ")}${field("DOCPROPERTY LastSavedBy", run(cache), true)}${run(" After")}</w:p>`);
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:creator>")) {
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
      parts.set("meta.xml", encode(decode(parts.get("meta.xml")).replace("Changed editor", "New editor")));
      const edited = createStoredZipArchive(Object.fromEntries(parts));
      await writeFuseFile(backing, "/source.odt", edited);
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/source.odt"], {filesystem: fs, ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(PdfDocument.load(await readFuseFile(backing, "/source.pdf")).getPage(0).extractText().replaceAll(" ", "").trim(), "BeforeNeweditorAfter");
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

for (const complex of [false, true]) it(`honors an explicitly locked editor property (${complex})`, async () => {
  const authored = field("DOCPROPERTY LastSavedBy", run("Locked cache"), complex)
    .replace(complex ? 'w:fldCharType="begin"' : '<w:fldSimple', complex ? 'w:fldCharType="begin" w:fldLock="true"' : '<w:fldSimple w:fldLock="true"');
  const output = await convert(document(`<w:p>${authored}</w:p>`));
  assert.equal(attr(inspect(output).fields[0]!, "fixed"), "true");
  assert.equal(PdfDocument.load(await convert(output, "odt", "pdf")).getPage(0).extractText().trim(), "Locked cache");
});

it("does not invent a modification date for a live editor field", async () => {
  const parts = readZipArchiveEntries(document(`<w:p>${field("DOCPROPERTY LastSavedBy", run("Cached editor"))}</w:p>`));
  parts.set("docProps/core.xml", encode(decode(parts.get("docProps/core.xml")).replace("<dcterms:modified>2025-01-02T03:04:05Z</dcterms:modified>", "")));
  const output = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  assert.ok(!decode(inspect(output).parts.get("meta.xml")).includes("<dc:date>"));
  assert.equal(text(inspect(output).fields[0]!), "Cached editor");
  assert.equal(PdfDocument.load(await convert(output, "odt", "pdf")).getPage(0).extractText().trim(), "");
});
