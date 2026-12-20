import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-story-set/expected.json" with {type: "json"};

import fieldReferences from "./fixtures/docx-odt-story-set/references.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value]));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, kind: string) {
  const entries = readZipArchiveEntries(output);
  const root = parseXml(decode(entries.get("styles.xml")), {retainContent: true}), nodes = [...elements(root)];
  const content = parseXml(decode(entries.get("content.xml")), {retainContent: true}), body = [...elements(content)];
  const story = nodes.find(node => node.name === `style:${kind}`)!;
  return {root, nodes, story, fields: [...elements(story)].filter(node => node.name === "text:variable-set"), body};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Explanatory source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl::handleFieldSet and txtflde FIELD_ID_VARIABLE_SET.
// Actual ODT-to-DOCX rereads restored SET in its original story, including
// value/formula edits to Katherine Johnson. PDF rereads hide the old cache.
// These tests check the recorded export contract without running an oracle.
for (const reference of references) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-set/${reference.name}.docx`, import.meta.url)));
  it(`retains the hidden assignment in its original story: ${reference.name}`, async () => {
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
      assert.equal(diagnostic, "");
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
      const {root, nodes, story, fields, body} = inspect(await readFuseFile(fs, "/output/source.odt"), reference.story);
      assert.deepEqual(fields.map(attributes), reference.assignments);
      assert.deepEqual(body.filter(node => node.name === "text:variable-decl").map(attributes), reference.declarations);
      assert.equal(nodes.filter(node => node.name === "text:variable-set").length, 1);
      assert.equal(body.filter(node => node.name === "text:variable-set").length, 0);
      assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
      assert.equal(text(story), "Field 1:  End.");
      for (const field of fields) {assert.equal(text(field), ""); assert.equal(field.children.length, 0);}
      const span = nodes.find(node => node.children.includes(fields[0]!))!;
      const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
      const properties = style.children.find(node => node.name === "style:text-properties")!;
      assert.equal(attr(properties, "fo:font-family"), "Arial");
      assert.equal(attr(properties, "fo:font-size"), "12pt");
    } finally {await fs.destroy();}
  });
  it(`suppresses hidden story caches in PDF, TXT and isolated RTF: ${reference.name}`, async () => {
    const files = new Map([["/source.docx", input]]);
    for (const format of ["pdf", "txt", "rtf"]) {
      const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.deepEqual(files.get("/source.txt"), encode(reference.txt));
    const pdf = PdfDocument.load(files.get("/source.pdf")!);
    assert.equal(pdf.pageCount, 2);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index).extractText();
      assert.ok(page.includes("Field 1: End."), page);
      assert.ok(page.includes(index ? "Body page two." : "Body page one."), page);
      assert.ok(!page.includes("Old assignment") && !page.includes("Ada Lovelace"), page);
    }
    const rtf = decode(files.get("/source.rtf"));
    assert.ok(rtf.includes(`\\${reference.story}`));
    assert.ok(rtf.includes("Field 1:") && rtf.includes("End."));
    assert.ok(!rtf.includes("Old assignment") && !rtf.includes("Ada Lovelace"));
    assert.deepEqual(files.get("/source.docx"), input);
  });
}

// Fresh actual WASM exports retain live gets. Grace/Grace is save-time
// presentation after reassignment, not replacement of positional field identity.
for (const reference of fieldReferences) it(`preserves recorded story variable identity and presentation: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-set/${reference.name}.docx`, import.meta.url)));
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
    const {nodes, story, body} = inspect(await readFuseFile(fs, "/output/source.odt"), reference.story);
    const fields = [...elements(story)].filter(node => ["text:variable-set", "text:variable-get"].includes(node.name));
    assert.deepEqual(fields.map(node => ({name: node.name, attributes: attributes(node), cache: text(node)})), reference.fields);
    assert.deepEqual(body.filter(node => node.name === "text:variable-decl").map(attributes), reference.declarations);
    assert.equal(text(story), reference.text);
    assert.equal(body.filter(node => ["text:variable-set", "text:variable-get"].includes(node.name)).length, 0);
    assert.equal(nodes.filter(node => node.name === "text:bookmark-ref").length, 0);
    for (const field of fields) {
      const span = nodes.find(node => node.children.includes(field))!;
      const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
      const properties = style.children.find(node => node.name === "style:text-properties")!;
      assert.equal(attr(properties, "fo:font-family"), "Arial");
      assert.equal(attr(properties, "fo:font-size"), "12pt");
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, complex: boolean, cache = "Old assignment", separate = true) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r>${separate ? '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run(cache) : ""}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${run(cache)}</w:fldSimple>`;
}
function source(story: string, body = run("Body")) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${body}</w:p><w:sectPr><w:headerReference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="story.xml"/></Relationships>'),
    "word/story.xml": encode(`<w:hdr ${ns}><w:p>${story}</w:p></w:hdr>`)
  });
}
for (const complex of [false, true]) it(`preserves adjacent story assignments, ordering, empty values and styles (${complex})`, async () => {
  const value = ' R&D <Ada> "Lovelace"\t🚀\nNext\r ';
  const input = source(run("Before ", "<w:b/>") + field(`SET Customer "${value.replaceAll('"', '\\"')}"`, complex, "cache".repeat(15000)) + run(" Between ") + field('SET Customer ""', complex) + field('SET Other "Last"', complex, "", false) + run(" After", "<w:i/>"), field('SET Customer "Body value"', false));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, story, fields, body} = inspect(files.get("/source.odt")!, "header");
  assert.equal(text(story), "Before  Between  After");
  assert.deepEqual(fields.map(node => attr(node, "office:string-value")), [value, "", "Last"]);
  assert.deepEqual(fields.map(node => attr(node, "text:formula")), [`ooow:${value}`, "ooow:", "ooow:Last"]);
  assert.ok(fields.every(node => attr(node, "text:display") === "none" && text(node) === ""));
  assert.deepEqual(body.filter(node => node.name === "text:variable-decl").map(node => attr(node, "text:name")), ["Customer", "Other"]);
  assert.deepEqual(body.filter(node => node.name === "text:variable-set").map(node => attr(node, "office:string-value")), ["Body value"]);
  const paragraph = [...elements(story)].find(node => node.name === "text:p")!;
  const ordered = (node: XmlElement): string => node.name === "text:variable-set" ? `[${attr(node, "office:string-value")}]`
    : node.name === "text:s" ? text(node) : node.content.map(part => part.kind === "element" ? ordered(part) : part.kind === "text" ? part.text : "").join("");
  assert.equal(ordered(paragraph), `Before [${value}] Between [][Last] After`);
  for (const [content, property] of [["Before ", "fo:font-weight"], [" After", "fo:font-style"]]) {
    const span = nodes.find(node => node.name === "text:span" && text(node) === content)!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, property!), content === "Before " ? "bold" : "italic");
  }
});

for (const complex of [false, true]) it(`retains an otherwise empty SET story and rejects unsupported grammar atomically (${complex})`, async () => {
  const input = source(field('SET Customer ""', complex));
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/source.docx"], files)).exitCode, 0);
  const {story, fields} = inspect(files.get("/source.odt")!, "header");
  assert.equal(text(story), "");
  assert.equal(fields.length, 1);
  for (const instruction of ['SET', 'SET Customer', 'SET Customer "Unclosed', 'SET Customer "Ada" extra', 'SET Customer "Ada" \\x', 'SET Customer "Ada"'.padEnd(257)]) {
    const input = source(field(instruction, complex)), saved = encode("previous ODT");
    const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.odt"), saved);
  }
});

for (const complex of [false, true]) it(`keeps story gets live across paragraphs, empty reassignment and ordinary styles (${complex})`, async () => {
  const input = source(field('SET Customer "Ada"', complex) + field('REF Customer', complex)
    + run(" Before ", "<w:b/>") + '</w:p><w:p>' + field('SET Customer ""', complex)
    + field('REF "Customer" \\* MERGEFORMAT', complex, "") + run(" After", "<w:i/>"));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, story} = inspect(files.get("/source.odt")!, "header");
  const fields = [...elements(story)].filter(node => ["text:variable-set", "text:variable-get"].includes(node.name));
  assert.deepEqual(fields.map(node => node.name), ["text:variable-set", "text:variable-get", "text:variable-set", "text:variable-get"]);
  assert.deepEqual(fields.filter(node => node.name === "text:variable-get").map(node => ({attributes: attributes(node), text: text(node)})),
    [{attributes: {"text:name": "Customer"}, text: ""}, {attributes: {"text:name": "Customer"}, text: ""}]);
  assert.equal(text(story), " Before  After");
  for (const [value, property, expected] of [[" Before ", "fo:font-weight", "bold"], [" After", "fo:font-style", "italic"]]) {
    const span = nodes.find(node => node.name === "text:span" && text(node) === value)!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, property!), expected);
  }
});

it("does not treat bookmark or unsupported story REF instructions as string variables", async () => {
  for (const instruction of ['REF Customer', 'REF Missing', 'REF Customer \\h', 'REF Customer extra', 'REF Customer'.padEnd(257)]) {
    const input = source('<w:bookmarkStart w:id="0" w:name="Customer"/>' + run("Bookmark") + '<w:bookmarkEnd w:id="0"/>'
      + (instruction === 'REF Customer' ? '' : field('SET Customer "Ada"', false)) + field(instruction, false));
    const saved = encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.odt"), saved);
  }
});

it("keeps variable story PDF and RTF unsupported and leaves TXT unchanged", async () => {
  const input = source(field('SET Customer "Ada"', true) + field('REF Customer', true));
  const files = new Map([["/source.docx", input]]);
  for (const format of ["pdf", "rtf"]) {
    const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.equal(files.has(`/source.${format}`), false);
  }
  assert.equal((await runSofficeCli(["--convert-to", "txt", "/source.docx"], files)).exitCode, 0);
  assert.deepEqual(files.get("/source.txt"), encode("\ufeffBody\n"));
});

for (const fieldName of ["variable-set", "variable-get"])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story ${fieldName} export atomic and bounded (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(field('SET Customer "Ada Lovelace"', true) + field("REF Customer", true));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes(`<text:${fieldName}`)) {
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
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
