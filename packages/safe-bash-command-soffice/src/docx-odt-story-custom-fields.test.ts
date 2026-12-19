import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-story-custom-fields/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(({name, value}) => [name, value]));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, kind = "header") {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  const story = nodes.find(node => node.name === `style:${kind}`)!;
  return {entries, nodes, story, fields: [...elements(story)].filter(node => node.name === "text:user-defined")};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Actual metadata-only reopenings update matching strings; stale and typed
// caches remain fixed until unlocked. No live oracle runs in these tests.
for (const reference of references) it(`retains recorded story DOCPROPERTY identity and cache: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-custom-fields/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {entries, nodes, story, fields} = inspect(files.get("/source.odt")!, reference.story);
  assert.equal(fields.length, 1);
  assert.deepEqual(attributes(fields[0]!), reference.attributes);
  assert.equal(text(fields[0]!), reference.cache);
  assert.equal(fields[0]!.children.length, 0);
  assert.equal(text(story), `Decision: ${reference.cache} End.`);
  const style = nodes.find(node => attr(node, "style:name") === reference.attributes["style:data-style-name"])!;
  assert.equal(style.name, reference.attributes["style:data-style-name"] === "N99" ? "number:boolean-style" : "number:number-style");
  assert.deepEqual(style.children.map(node => ({name: node.name, attributes: attributes(node)})), reference.attributes["style:data-style-name"] === "N99"
    ? [{name: "number:boolean", attributes: {}}]
    : [{name: "number:number", attributes: {"number:min-integer-digits": "1"}}]);
  const span = nodes.find(node => node.children.includes(fields[0]!))!;
  const formatting = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!.children[0]!;
  assert.equal(attr(formatting, "fo:font-family"), "Arial");
  assert.equal(attr(formatting, "fo:font-size"), "12pt");
  const body = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  assert.equal(body.filter(node => node.name === "text:user-defined" || node.name === "text:title").length, 0);
  assert.equal(text(body.find(node => node.name === "office:text")!), "Body page one.Body page two.");
  const meta = [...elements(parseXml(decode(entries.get("meta.xml")), {retainContent: true}))];
  assert.deepEqual(meta.filter(node => node.name === "meta:user-defined").map(node => ({attributes: attributes(node), text: text(node)})).sort((a, b) => a.attributes["meta:name"]!.localeCompare(b.attributes["meta:name"]!)),
    [...reference.properties].sort((a, b) => a.attributes["meta:name"].localeCompare(b.attributes["meta:name"])));
  if (reference.name.startsWith("shadow")) assert.equal(text(meta.find(node => node.name === "dc:title")!), "Built-in title");
  const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(txt.exitCode, 0, txt.stderr);
  assert.deepEqual(files.get("/source.txt"), encode(reference.txt));
  const pdfResult = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(pdfResult.exitCode, 0, pdfResult.stderr);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < pdf.pageCount; page++) assert.ok(pdf.getPage(page).extractText().includes(`Decision: ${reference.cache} End.`));
  assert.deepEqual(files.get("/source.docx"), input);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (content: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr>${content}</w:r>`;
function source(complex: boolean, instruction = 'DOCPROPERTY "Client Name" \\* MERGEFORMAT', cache = "Ada Lovelace", locked = false, table = false) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cached = run(`<w:t xml:space="preserve">${escape(cache.slice(0, 1))}</w:t>`, "<w:b/>") + run(`<w:t xml:space="preserve">${escape(cache.slice(1))}</w:t>`, "<w:i/>");
  const lock = locked ? ' w:fldLock="true"' : "";
  const field = complex ? run(`<w:fldChar w:fldCharType="begin"${lock}/>`)
    + run(`<w:instrText>${escape(instruction.slice(0, 14))}</w:instrText>`) + run(`<w:instrText>${escape(instruction.slice(14))}</w:instrText>`)
    + run('<w:fldChar w:fldCharType="separate"/>') + cached + run('<w:fldChar w:fldCharType="end"/>', "<w:i/>")
    : `<w:fldSimple w:instr="${escape(instruction)}"${lock}>${cached}</w:fldSimple>`;
  const paragraph = `<w:p>${run('<w:t xml:space="preserve">Before </w:t>')}${field}${field}${run('<w:t xml:space="preserve"> After</w:t>', complex ? "<w:i/>" : "<w:b/>")}<w:fldSimple w:instr="PAGE">${run("<w:t>99</w:t>")}</w:fldSimple></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("<w:t>Body</w:t>")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="story.xml"/></Relationships>'),
    "word/story.xml": encode(`<w:hdr ${ns}>${table ? `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="8640"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="8640" w:type="dxa"/></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:hdr>`),
    "docProps/core.xml": encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Built-in title</dc:title></cp:coreProperties>'),
    "docProps/custom.xml": encode(`<c:Properties xmlns:c="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:v="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><c:property name="Client Name"><v:lpwstr>Ada Lovelace</v:lpwstr></c:property><c:property name="Title"><v:lpwstr>Custom title</v:lpwstr></c:property><c:property name="R&amp;D &quot;名&quot;"><v:lpwstr> A  &amp; &lt;B&gt; Ω </v:lpwstr></c:property></c:Properties>`)
  });
}
for (const complex of [false, true]) for (const example of [
  {name: "matching", cache: "Ada Lovelace", fixed: undefined},
  {name: "stale", cache: "Old value", fixed: "true"},
  {name: "shorter", cache: "Ada", fixed: "true"},
  {name: "longer", cache: "Ada Lovelace!", fixed: "true"},
  {name: "same length", cache: "ada Lovelace", fixed: "true"},
  {name: "empty", cache: "", fixed: "true"},
  {name: "locked", cache: "Ada Lovelace", locked: true, fixed: "true"},
  {name: "custom Title", cache: "Custom title", instruction: 'DOCPROPERTY "Title"', fixed: undefined},
  {name: "quoted name and whitespace", cache: " A  & <B> Ω ", instruction: `docproperty "${'R&D "名"'.replaceAll('"', '\\"')}" \\* mergeformat`, fixed: undefined},
  {name: "table", cache: "Ada Lovelace", table: true, fixed: undefined}
]) it(`preserves story field boundaries and cache state (${complex}, ${example.name})`, async () => {
  const files = new Map([["/source.docx", source(complex, example.instruction, example.cache, example.locked, example.table)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, story, fields} = inspect(files.get("/source.odt")!);
  assert.equal(fields.length, 2);
  assert.equal(text(story), `Before ${example.cache}${example.cache} After1`);
  assert.equal(nodes.filter(node => node.name === "text:title").length, 0);
  for (const field of fields) {
    assert.equal(text(field), example.cache);
    assert.equal(field.children.length, 0);
    assert.equal(attr(field, "text:fixed"), example.fixed);
    const span = nodes.find(node => node.children.includes(field))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-weight"), "normal");
    assert.equal(attr(properties, "fo:font-style"), complex || example.cache ? "italic" : "normal");
  }
});

for (const complex of [false, true]) it(`rejects missing, unsupported and oversized custom story instructions atomically (${complex})`, async () => {
  for (const instruction of ['DOCPROPERTY', 'DOCPROPERTY ""', 'DOCPROPERTY "Unclosed', 'DOCPROPERTY "Client Name"extra', 'DOCPROPERTY Missing', 'DOCPROPERTY "client name"', 'DOCPROPERTY "Client Name" \\* Upper', 'DOCPROPERTY "Client Name"'.padEnd(257)]) {
    const input = source(complex, instruction), saved = encode("previous ODT");
    const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.odt"), saved);
  }
});

it("bounds custom story caches during collection", async () => {
  const files = new Map([["/source.docx", source(true, undefined, "cache ".repeat(10000))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit on the page"), result.stderr);
  assert.equal(files.has("/source.odt"), false);
});

for (const mode of ["command", "storage", "cancel serialization", "cancel publication", "output limit"] as const)
it(`bounds story custom cache storage and preserves atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const value = "Ada Lovelace", saved = encode("previous ODT");
  const input = source(true);
  const scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).startsWith('<text:user-defined ')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel serialization") controller.abort(failure);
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
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const {fields} = inspect(await readFuseFile(backing, "/source.odt"));
      assert.equal(fields.length, 2); assert.equal(text(fields[0]!), value); assert.equal(attr(fields[0]!, "text:fixed"), undefined);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
