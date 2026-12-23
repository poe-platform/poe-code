import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-story-noteref/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
type Note = "footnote" | "endnote";
function field(complex: boolean, cache = run("77"), instruction = "NOTEREF NoteOne \\h") {
  return complex ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>' + escape(instruction.slice(0, 4)) + '</w:instrText></w:r><w:r><w:instrText>' + escape(instruction.slice(4)) + '</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function source(kind: Note, content: string, story = "body") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Original note")}<w:bookmarkStart w:id="42" w:name="NoteOne"/><w:r><w:${kind}Reference w:id="1"/></w:r><w:bookmarkEnd w:id="42"/>${run(" follows.")}</w:p><w:p>${story === "body" ? content : ""}</w:p><w:p>${run("Final body paragraph.")}</w:p>${story === "body" ? "" : `<w:sectPr><w:${story}Reference w:type="default" r:id="story"/></w:sectPr>`}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="note" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/>${story === "body" ? "" : `<Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}" Target="story.xml"/>`}</Relationships>`),
    ...(story === "body" ? {} : {"word/story.xml": encode(`<w:${story === "header" ? "hdr" : "ftr"} ${ns}><w:p>${content}</w:p></w:${story === "header" ? "hdr" : "ftr"}>`)}),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run(`${kind.toUpperCase()} MARKER`)}</w:p></w:${kind}></w:${kind}s>`)
  });
}
function inspect(output: Uint8Array, story = "body") {
  const root = parseXml(decode(readZipArchiveEntries(output).get(story === "body" ? "content.xml" : "styles.xml")), {retainContent: true});
  const fields: {instruction: string | undefined; result: string}[] = [], spans: {text: string; style: string | undefined}[] = [], nodes: XmlElement[] = [];
  let body = "", start: number | undefined, location = "";
  const boundaries: string[] = [];
  function walk(node: XmlElement) {
    nodes.push(node);
    const parentLocation = location;
    if (node.name === "style:header" || node.name === "style:footer") location = node.name.slice(6);
    if (node.name === "field:fieldmark-start") {
      if (story !== "body") assert.equal(location, story);
      assert.equal(start, undefined);
      assert.equal(attr(node, "field:type"), "vnd.oasis.opendocument.field.UNHANDLED");
      const parameters = Object.fromEntries(node.children.map(child => [attr(child, "field:name"), attr(child, "field:value")]));
      assert.equal(parameters["vnd.oasis.opendocument.field.id"], "72");
      fields.push({instruction: parameters["vnd.oasis.opendocument.field.code"], result: ""});
      boundaries.push("start");
    } else if (node.name === "field:fieldmark-separator") {start = body.length; boundaries.push("separator");}
    else if (node.name === "field:fieldmark-end") {
      assert.notEqual(start, undefined);
      fields.at(-1)!.result = body.slice(start); start = undefined; boundaries.push("end");
    } else if (node.name === "text:s") body += " ".repeat(Number(attr(node, "text:c") ?? 1));
    else if (node.name === "text:tab") body += "\t";
    else if (node.name === "text:line-break") body += "\n";
    else {
      const before = body.length;
      for (const part of node.content) {
        if (part.kind === "element") walk(part);
        else if (part.kind === "text") body += part.text;
      }
      if (node.name === "text:span") spans.push({text: body.slice(before), style: attr(node, "text:style-name")});
    }
    location = parentLocation;
  }
  walk(root);
  assert.equal(start, undefined);
  assert.deepEqual(boundaries, fields.flatMap(() => ["start", "separator", "end"]));
  return {fields, body, spans, nodes};
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return files.get("/source.odt")!;
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0:
// simple/complex matched and simple missing targets retain UNHANDLED/id 72,
// the NOTEREF instruction and cached 77 for both footnotes and endnotes.
// Reference ODT-to-DOCX rereads restore NOTEREF, without evaluating its target.
for (const kind of ["footnote", "endnote"] as const) for (const complex of [false, true])
for (const target of ["NoteOne", "Missing"])
it(`preserves body NOTEREF and the real ${kind} (${complex}, ${target})`, async () => {
  const instruction = `NOTEREF ${target} \\h`;
  const result = inspect(await convert(source(kind, run("See note ") + field(complex, run("77"), instruction) + run(" here."))));
  assert.deepEqual(result.fields, [{instruction, result: "77"}]);
  assert.ok(result.body.includes("See note 77 here."), result.body);
  assert.ok(result.body.includes("Original note") && result.body.includes(" follows.") && result.body.endsWith("Final body paragraph."), result.body);
  const notes = result.nodes.filter(node => node.name === "text:note");
  assert.equal(notes.length, 1);
  assert.equal(attr(notes[0]!, "text:note-class"), kind);
  assert.ok(result.nodes.some(node => node.name === "text:note-body"));
  assert.ok(result.body.includes(`${kind.toUpperCase()} MARKER`));
  assert.deepEqual(result.nodes.filter(node => node.name === "text:note-citation").map(node => node.text), [kind === "footnote" ? "1" : "i"]);
  assert.deepEqual(result.nodes.filter(node => node.name.startsWith("text:bookmark")).map(node => attr(node, "text:name")), ["NoteOne", "NoteOne"]);
});

for (const story of ["body", "header", "footer"]) for (const complex of [false, true]) it(`preserves NOTEREF boundaries, switches and styled caches (${story}, ${complex})`, async () => {
  const instruction = 'NOTEREF "NoteOne" \\h \\p \\f \\* MERGEFORMAT';
  const result = inspect(await convert(source("footnote", field(complex, "") + run("Before ") + field(complex, run("7", "<w:b/>") + run("7", "<w:i/>"), instruction) + field(complex, run("Other")) + run(" After") + field(complex, ""), story)), story);
  assert.deepEqual(result.fields.map(value => value.result), ["", "77", "Other", ""]);
  assert.equal(result.fields[1]!.instruction, instruction);
  assert.ok(result.body.includes("Before 77Other After"));
  for (const [property, value] of [["fo:font-weight", "bold"], ["fo:font-style", "italic"]]) {
    const style = result.nodes.find(node => node.name === "style:style" && node.children.some(child => attr(child, property!) === value));
    assert.ok(style, property);
    assert.ok(result.spans.some(span => span.style === attr(style, "style:name") && span.text === "7"), property);
  }
});

it("keeps neighboring PAGE and NUMPAGES fields live and unknown instructions opaque", async () => {
  const result = inspect(await convert(source("footnote", field(true) + field(false, run("99"), "PAGE") + field(true, run("99"), "NUMPAGES"))));
  assert.deepEqual(result.fields, [{instruction: "NOTEREF NoteOne \\h", result: "77"}]);
  assert.deepEqual(result.nodes.filter(node => node.name === "text:page-number" || node.name === "text:page-count").map(node => node.name), ["text:page-number", "text:page-count"]);
  for (const complex of [false, true]) for (const instruction of ["NOTEREFOTHER NoteOne", "NOTEREF NoteOne".padEnd(257)]) {
    assert.deepEqual(inspect(await convert(source("footnote", field(complex, run("77"), instruction)))).fields, []);
  }
});

it("retains NOTEREF through the public command route without modifying source bytes", async () => {
  const fs = createMemoryFuseFileSystem(), input = source("endnote", run("See note ") + field(true) + run(" here."));
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/output/source.odt")).fields, [{instruction: "NOTEREF NoteOne \\h", result: "77"}]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

// Recorded with the same reference build above, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Its ODT-to-DOCX reread restores
// NOTEREF in the same header/footer, independently of the real body note.
for (const reference of references) it(`preserves recorded NOTEREF story semantics (${reference.name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-noteref/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/output/source.odt"), story = inspect(output, reference.story), body = inspect(output);
    assert.deepEqual(story.fields, [{instruction: reference.instruction, result: "77"}]);
    assert.equal(story.body, reference.text);
    assert.deepEqual(body.fields, []);
    assert.ok(body.body.includes("Original note") && body.body.includes(" follows.") && body.body.endsWith("Final body paragraph."), body.body);
    assert.ok(body.body.includes(`${reference.kind.toUpperCase()} MARKER`));
    assert.deepEqual(body.nodes.filter(node => node.name === "text:note").map(node => attr(node, "text:note-class")), [reference.kind]);
    assert.deepEqual(body.nodes.filter(node => node.name === "text:note-citation").map(node => node.text), [reference.kind === "footnote" ? "1" : "i"]);
    assert.deepEqual(body.nodes.filter(node => node.name.startsWith("text:bookmark")).map(node => attr(node, "text:name")), ["NoteOne", "NoteOne"]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

for (const story of ["header", "footer"]) for (const complex of [false, true])
it(`keeps missing NOTEREF targets cached and neighboring pagination live (${story}, ${complex})`, async () => {
  const instruction = "NOTEREF Missing \\h";
  const result = inspect(await convert(source("endnote", run("Before ") + field(complex, run("77"), instruction) + field(false, run("99"), "PAGE") + field(true, run("99"), "NUMPAGES") + run(" After"), story)), story);
  assert.deepEqual(result.fields, [{instruction, result: "77"}]);
  assert.equal(result.body, "Before 7711 After");
  assert.deepEqual(result.nodes.filter(node => node.name === "text:page-number" || node.name === "text:page-count").map(node => node.name), ["text:page-number", "text:page-count"]);
});

it("rejects unsupported, oversized and malformed story fields without publishing output", async () => {
  for (const content of [
    field(false, run("77"), "NOTEREFOTHER NoteOne"),
    field(true, run("77"), "NOTEREF NoteOne".padEnd(257)),
    field(false, field(true)),
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>NOTEREF NoteOne</w:instrText></w:r>',
    field(true, run("x".repeat(20000)))
  ]) {
    const input = source("footnote", content, "header"), saved = encode("previous ODT");
    const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("header/footer"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.odt"), saved);
  }
});

it("streams large Unicode NOTEREF caches without evaluating them", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const cache = "x".repeat(16383) + "🚀 & <answer>\t  end\n";
  for (const complex of [false, true]) {
    const result = inspect(await convert(source("footnote", run("Before ") + field(complex, run(cache)) + run(" After"))));
    assert.deepEqual(result.fields, [{instruction: "NOTEREF NoteOne \\h", result: cache}]);
  }
});

for (const story of ["body", "footer"]) for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps NOTEREF export bounded and atomic (${story}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footnote", field(true, run(story === "body" ? "x".repeat(16383) + "🚀 & <answer>" : "77")), story), saved = encode("previous ODT"), scratch = new Set<unknown>();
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
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
