import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  // XMLSimpleDocInfoImportContext reads only direct character data for fixed
  // fields. Nested spans and text:s silently lose the cached presentation.
  for (const field of nodes.filter(node => node.name === "text:initial-creator")) {
    assert.equal(field.content.filter(part => part.kind === "text").map(part => part.text).join(""), text(field));
    assert.equal(field.children.length, 0);
  }
  return {parts, nodes, fields: nodes.filter(node => node.name === "text:initial-creator"), body: text(nodes.find(node => node.name === "office:text")!)};
}
async function convert(input: Uint8Array, mode: "map" | "file" | "command", from = "docx", to = "odt") {
  const original = input.slice(), args = ["--headless", "--convert-to", to, "--outdir", "/", `/source.${from}`];
  if (mode === "map") {
    const files = new Map([[`/source.${from}`, input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get(`/source.${from}`), original);
    return files.get(`/source.${to}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/source.${from}`, input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/source.${from}`), original);
    return await readFuseFile(fs, `/source.${to}`);
  } finally {await fs.destroy();}
}

// Recorded from Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Direct AUTHOR becomes
// text:initial-creator text:fixed="true", even without a DOCX field lock.
// Metadata edits preserve its cached presentation, including stale values.
const cases = ["direct-simple", "direct-complex", "direct-stale", "literal-original", "literal-changed"];
for (const name of cases)
it(`retains fixed AUTHOR fields and literal names: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-author-field/${name}.docx`, import.meta.url)));
  const {parts, fields, body, nodes} = inspect(await convert(input, "map"));
  const literal = name.startsWith("literal"), cache = name.endsWith("stale") ? "Stale Cache" : name === "literal-changed" ? "Changed author" : "Original author";
  assert.equal(fields.length, literal ? 0 : 1);
  assert.equal(body, `Before ${cache} After`);
  if (!literal) {
    assert.equal(text(fields[0]!), cache);
    assert.equal(attr(fields[0]!, "text:fixed"), "true");
  }
  const metadata = [...elements(parseXml(decode(parts.get("meta.xml")), {retainContent: true}))];
  assert.equal(text(metadata.find(node => node.name === "meta:initial-creator")!), "Original author");
  const control = inspect(await convert(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-author-field/literal-original.docx", import.meta.url))), "map"));
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const controlStyles = [...elements(parseXml(decode(control.parts.get("styles.xml")), {retainContent: true}))];
  assert.deepEqual(styles.filter(node => node.name === "style:page-layout"), controlStyles.filter(node => node.name === "style:page-layout"));
  for (const tag of ["style:text-properties", "style:paragraph-properties"]) {
    const controlProperties = control.nodes.filter(node => node.name === tag);
    for (const properties of nodes.filter(node => node.name === tag)) assert.ok(controlProperties.some(control => JSON.stringify(control) === JSON.stringify(properties)));
  }
  for (const author of ["Original author", "Changed author"]) {
    parts.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"><office:meta><meta:initial-creator>${author}</meta:initial-creator></office:meta></office:document-meta>`));
    const pdf = PdfDocument.load(await convert(createStoredZipArchive(Object.fromEntries(parts)), "file", "odt", "pdf"));
    assert.equal(pdf.getPage(0).extractText().replaceAll(" ", "").trim(), `Before${cache.replaceAll(" ", "")}After`);
  }
});

for (const mode of ["file", "command"] as const) it(`preserves AUTHOR fields through ${mode}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-author-field/direct-complex.docx", import.meta.url)));
  const {fields, body} = inspect(await convert(input, mode));
  assert.equal(fields.length, 1);
  assert.equal(attr(fields[0]!, "text:fixed"), "true");
  assert.equal(text(fields[0]!), "Original author");
  assert.equal(body, "Before Original author After");
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
const document = (body: string) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`),
  "docProps/core.xml": encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Changed author</dc:creator></cp:coreProperties>')
});
function field(instruction: string, cache: string, complex = false, locked = false) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin" w:fldLock="${locked}"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 3))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(3))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}" w:fldLock="${locked}">${cache}</w:fldSimple>`;
}
for (const complex of [false, true]) it(`preserves author ranges, closure style and fixed state regardless of locks (${complex})`, async () => {
  const cached = run("Stale ", "<w:b/>") + run("Cache", '<w:i/><w:color w:val="125678"/>');
  const input = document(run("Before ") + field(" author \\* MERGEFORMAT ", cached, complex) + field("AUTHOR", run("Original author"), complex, true) + run(" literal AUTHOR ") + field('DOCPROPERTY "Author"', run("Property cache"), complex) + run(" After"));
  const output = await convert(input, "map"), {fields, nodes, body} = inspect(output);
  assert.equal(fields.length, 2);
  assert.deepEqual(fields.map(text), ["Stale Cache", "Original author"]);
  for (const field of fields) assert.equal(attr(field, "text:fixed"), "true");
  assert.equal(body, "Before Stale CacheOriginal author literal AUTHOR Property cache After");
  const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
  const properties = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!.children[0]!;
  assert.equal(attr(properties, "fo:font-weight"), "normal");
  assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
  assert.equal(attr(properties, "fo:color") ?? "#000000", complex ? "#000000" : "#125678");
  const pdf = PdfDocument.load(await convert(output, "file", "odt", "pdf"));
  assert.equal(pdf.getPage(0).extractText().replaceAll(" ", "").trim(), body.replaceAll(" ", ""));
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps author field publication bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const cache = "  " + "a".repeat(16381) + "🚀  R&D <draft>  ";
  const cached = run(cache.slice(0, 16383), "<w:b/>") + run(cache.slice(16383), "<w:i/>");
  const input = document(field("AUTHOR", cached, mode !== "command")), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('<text:initial-creator text:fixed="true">')) {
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
    const args = ["--convert-to", "odt", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command"
      ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const {fields, body, nodes} = inspect(await readFuseFile(backing, "/source.odt"));
      assert.equal(fields.length, 1);
      assert.equal(text(fields[0]!), cache);
      assert.equal(body, cache);
      const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
      const properties = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!.children[0]!;
      assert.equal(attr(properties, "fo:font-weight"), "normal");
      assert.equal(attr(properties, "fo:font-style"), mode === "command" ? "italic" : "normal");
    } else if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    if (mode !== "file" && mode !== "command") assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
