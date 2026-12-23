import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-sectionpages/expected.json" with {type: "json"};
import {DocxBodyFields, docxSectionPagesInstruction} from "./docx-body-fields.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, kind = "body") {
  const root = parseXml(decode(readZipArchiveEntries(output).get(kind === "body" ? "content.xml" : "styles.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  const story = nodes.find(node => node.name === (kind === "body" ? "office:text" : `style:${kind}`))!;
  const fields: {type: string | undefined; params: Record<string, string | undefined>; cache: string}[] = [];
  let active: typeof fields[number] | undefined;
  const visit = (node: XmlElement) => {
    if (node.name === "field:fieldmark-start") {
      assert.equal(active, undefined);
      active = {type: attr(node, "field:type"), params: Object.fromEntries(node.children.map(param => [attr(param, "field:name")!, attr(param, "field:value")])), cache: ""};
      fields.push(active); return;
    }
    if (node.name === "field:fieldmark-end") {assert.ok(active); active = undefined; return;}
    if (node.name === "text:s") {if (active) active.cache += text(node); return;}
    for (const part of node.content) {
      if (part.kind === "element") visit(part);
      else if (part.kind === "text" && active) active.cache += part.text;
    }
  };
  visit(story); assert.equal(active, undefined);
  assert.equal([...elements(story)].filter(node => node.name === "field:fieldmark-separator").length, fields.length);
  return {fields, nodes, story, text: text(story)};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Its ODT -> DOCX reread restores SECTIONPAGES; the cached 77 is not recalculated.
for (const reference of references) it(`preserves recorded SECTIONPAGES metadata and cache (${reference.name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-sectionpages/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const resultOdt = inspect(await readFuseFile(fs, "/output/source.odt"), reference.kind);
    assert.deepEqual(resultOdt.fields, [{type: reference.type, params: reference.params, cache: reference.cache}]);
    assert.ok(resultOdt.text.includes("Before SECTIONPAGES: 77 After."), resultOdt.text);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 5))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(5))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function source(content: string, kind = "body") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${kind === "body" ? content : run("Body")}</w:p>${kind === "body" ? "" : `<w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr>`}</w:body></w:document>`),
    ...(kind === "body" ? {} : {
      "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
      "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}><w:p>${content}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)
    })
  });
}
for (const kind of ["body", "header", "footer"]) for (const complex of [false, true]) it(`keeps field boundaries and split cache formatting (${kind}, ${complex})`, async () => {
  const instruction = ' SECTIONPAGES \\* MERGEFORMAT ';
  const input = source(run("Before ") + field(instruction, run("7", "<w:b/>") + run("7", "<w:i/>"), complex) + field("SECTIONPAGES", "", complex) + field("SECTIONPAGES", run("88"), complex) + run(" After"), kind);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = inspect(files.get("/source.odt")!, kind);
  assert.deepEqual(output.fields.map(value => [value.params["vnd.oasis.opendocument.field.code"], value.cache]), [[instruction, "77"], ["SECTIONPAGES", ""], ["SECTIONPAGES", "88"]]);
  assert.equal(output.text, "Before 7788 After");
  const properties = (node: XmlElement) => output.nodes.find(style => style.name === "style:style" && attr(style, "style:name") === attr(node, "text:style-name"))?.children.find(child => child.name === "style:text-properties");
  const spans = [...elements(output.story)].filter(node => node.name === "text:span" && text(node) === "7");
  assert.equal(spans.length, 2);
  assert.equal(attr(properties(spans[0]!)!, "fo:font-weight"), "bold");
  assert.equal(attr(properties(spans[1]!)!, "fo:font-style"), "italic");
  assert.deepEqual(files.get("/source.docx"), input);
});

it("keeps SECTIONPAGES cached through chunk boundaries in the file SDK", async () => {
  const cache = "x".repeat(16383) + "🚀 & <77>";
  const input = source(field("SECTIONPAGES", run(cache), true));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.equal(inspect(await readFuseFile(fs, "/source.odt")).fields[0]?.cache, cache);
  } finally {await fs.destroy();}
});

it("bounds SECTIONPAGES instructions and resets complex field identity", () => {
  assert.equal(docxSectionPagesInstruction("sectionpages".padEnd(256)), "sectionpages".padEnd(256));
  for (const instruction of ["SECTIONPAGESOTHER", "SECTION", "SECTIONPAGES".padEnd(257), "SECTIONPAGES\0"])
    assert.equal(docxSectionPagesInstruction(instruction), undefined);
  const fields = new DocxBodyFields();
  fields.marker("begin", 17); fields.addInstruction("SECTION"); fields.addInstruction("PAGES"); fields.marker("separate");
  assert.deepEqual(fields.document, {name: "section-pages", instruction: "SECTIONPAGES", id: 17, fixed: false});
  assert.equal(fields.suppress, false);
  fields.marker("end"); assert.equal(fields.document, undefined);
  fields.marker("begin"); fields.addInstruction("SECTIONPAGES" + " ".repeat(10000)); fields.marker("separate");
  assert.equal(fields.document, undefined); fields.marker("end");
});

it("keeps PAGE and NUMPAGES live next to cached SECTIONPAGES", async () => {
  for (const kind of ["body", "header", "footer"]) {
    const input = source(field("SECTIONPAGES", run("77"), true) + field("PAGE", run("99"), false) + field("NUMPAGES", run("99"), true), kind);
    const files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = inspect(files.get("/source.odt")!, kind);
    assert.deepEqual(output.fields.map(value => value.cache), ["77"]);
    assert.equal(output.text, "7711");
    assert.deepEqual([...elements(output.story)].filter(node => node.name === "text:page-number" || node.name === "text:page-count").map(node => node.name), ["text:page-number", "text:page-count"]);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps SECTIONPAGES export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(field("SECTIONPAGES", run("77"), true), "footer"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("vnd.oasis.opendocument.field.UNHANDLED")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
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
    const limits = mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {};
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal, limits,
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    if (mode !== "input limit") assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
