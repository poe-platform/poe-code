import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-sequence-field/expected.json" with {type: "json"};
import mergeformats from "./fixtures/docx-sequence-mergeformat/odt.json" with {type: "json"};
import arabic from "./fixtures/docx-sequence-arabic/odt.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  return {root, nodes, fields: nodes.filter(node => node.name === "text:sequence"), body: text(nodes.find(node => node.name === "office:text")!)};
}

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: ODT retains stale 77/88/99
// presentations and named increment formulas. Actual reference ODT reopening
// evaluates 1/1/2; editing only the first formula to ooow:5 yields 5/1/6.
// No-switch diagnostics lose names in that build and are not counter evidence.
// Arabic and arabic recordings use this same build: PDF evaluates 1/1/2;
// ODT keeps named formulas and caches; RTF normalizes the switch to ARABIC.
// MERGEFORMAT recordings use the same WASM build: the first numeric switch wins.
// MERGEFORMAT before ROMAN defaults to Arabic; ROMAN before MERGEFORMAT stays I.
// Explanatory DomainMapper_Impl.cxx 5221–5295 and 8197–8248 at d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1
// is source context, not exact-build attestation. No live oracle is invoked.
for (const reference of [...references, ...arabic, ...mergeformats]) it(`preserves editable named SEQ captions: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${arabic.some(item => item.name === reference.name) ? "docx-sequence-arabic" : mergeformats.some(item => item.name === reference.name) ? "docx-sequence-mergeformat" : "docx-odt-sequence-field"}/${reference.name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {root, nodes, fields, body} = inspect(await readFuseFile(fs, "/source.odt"));
    assert.deepEqual(fields.map(node => ({name: attr(node, "text:name"), formula: attr(node, "text:formula"), format: attr(node, "style:num-format"), cache: text(node)})), reference.fields);
    assert.deepEqual(nodes.filter(node => node.name === "text:sequence-decl").map(node => [attr(node, "text:name"), attr(node, "text:display-outline-level")]), [["Figure", "0"], ["Table", "0"]]);
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    for (const field of fields) {
      assert.equal(field.children.length, 0, "Writer imports presentation as direct character data");
      const span = nodes.find(node => node.name === "text:span" && node.children.includes(field))!;
      const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
      const properties = style.children.find(node => node.name === "style:text-properties")!;
      assert.equal(attr(properties, "fo:font-family"), "Arial");
      assert.equal(attr(properties, "fo:font-size"), "12pt");
    }
    assert.equal(body, "Caption 1: 77 End.Caption 2: 88 End.Caption 3: 99 End.Body page two.");
    const files = new Map([["/source.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.equal(decode(files.get("/source.txt")), "Caption 1: 77 End.\nCaption 2: 88 End.\nCaption 3: 99 End.\nBody page two.\n");
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:b/><w:color w:val="224466"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
async function convert(body: string) {
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return inspect(files.get("/source.odt")!);
}
for (const complex of [false, true]) for (const formula of ["7", "Figure"]) it(`keeps full split caches, independent names and closure formatting (${complex}, ${formula})`, async () => {
  const cache = "a".repeat(16383) + "🚀 & <old>  tail";
  const {nodes, fields, body} = await convert(run("Before ") + field(formula === "7" ? 'SEQ Figure \\r 7 \\* ROMAN' : 'SEQ Figure \\c \\* ROMAN', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), '<w:i/><w:color w:val="663399"/>'), complex) + field('SEQ Table \\* roman', run("Other"), complex) + field('SEQ Figure \\* ALPHABETIC', run("Last"), complex) + run(" After"));
  assert.deepEqual(fields.map(node => attr(node, "text:name")), ["Figure", "Table", "Figure"]);
  assert.equal(attr(fields[0]!, "text:formula"), `ooow:${formula}`);
  assert.deepEqual(fields.map(node => attr(node, "style:num-format")), ["I", "i", "A"]);
  assert.equal(text(fields[0]!), cache);
  assert.equal(fields[0]!.children.length, 0);
  assert.equal(body, `Before ${cache}OtherLast After`);
  const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:font-weight"), complex ? "bold" : "normal");
  assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
  assert.equal(attr(properties, "fo:color"), complex ? "#224466" : "#663399");
});

for (const complex of [false, true]) it(`retains integer restart constants without rounding (${complex})`, async () => {
  const constants = ["0", "-3", "+7", "9007199254740993"];
  const {fields} = await convert(constants.map(restart => field(` SEQ Figure \\* ARABIC \\r ${restart} `.padEnd(256), run("stale"), complex)).join(""));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), constants.map(restart => [`ooow:${restart}`, "stale"]));
});

for (const complex of [false, true]) it(`keeps adjacent repeat fields distinct at the instruction bound (${complex})`, async () => {
  const instructions = ['SEQ Figure \\c', 'SEQ Figure \\c \\* ARABIC', 'SEQ Figure \\* ARABIC \\c'];
  const {fields, body} = await convert(instructions.map(instruction => field(instruction.padEnd(256), run("Same"), complex)).join(""));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), instructions.map(() => ["ooow:Figure", "Same"]));
  assert.equal(body, "SameSameSame");
});

it("keeps ordinary named defaults without inheriting the reference no-switch name-loss defect", async () => {
  const {fields} = await convert(field("SEQ Figure", run("77"), false) + field("SEQ Table", run("88"), true));
  assert.deepEqual(fields.map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format")]), [["Figure", "ooow:Figure+1", "1"], ["Table", "ooow:Table+1", "1"]]);
});

for (const complex of [false, true]) it(`keeps empty formatted occurrences and following decimal fields independent (${complex})`, async () => {
  const {fields, nodes, body} = await convert(field('SEQ Figure \\* alphabetic', run(""), complex) +
    field('SEQ Figure \\* ARABIC', run(" A  & <B> Ω "), complex) + field("SEQ Table", run("99"), complex) +
    field("TITLE", run("Title cache"), complex));
  assert.deepEqual(fields.map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format"), text(node)]), [
    ["Figure", "ooow:Figure+1", "a", ""], ["Figure", "ooow:Figure+1", "1", " A  & <B> Ω "], ["Table", "ooow:Table+1", "1", "99"]
  ]);
  assert.equal(text(nodes.find(node => node.name === "text:title")!), "Title cache");
  assert.equal(body, " A  & <B> Ω 99Title cache");
});

it("preserves a formatted increment at the exact instruction length limit", async () => {
  const name = "F".repeat(256 - "SEQ ".length - " \\* ROMAN".length);
  const {fields} = await convert(field(`SEQ ${name} \\* ROMAN`, run("77"), true));
  assert.deepEqual(fields.map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format")]), [[name, `ooow:${name}+1`, "I"]]);
});

it("declares each distinct counter once across many adjacent captions", async () => {
  const names = Array.from({length: 64}, (_, index) => `Caption_${index}`);
  const {nodes, fields, body} = await convert([...names, ...names].map(name => field(`SEQ ${name} \\* ARABIC`, run("77"), false)).join(""));
  assert.deepEqual(nodes.filter(node => node.name === "text:sequence-decl").map(node => attr(node, "text:name")), names);
  assert.deepEqual(fields.map(node => attr(node, "text:name")), [...names, ...names]);
  assert.equal(body, "77".repeat(128));
});

it("leaves unsupported switches, malformed names and oversized instructions as cached text", async () => {
  const instructions = ['SEQ', 'SEQ Figure \\r 7+1 \\* ARABIC', 'SEQ Figure \\r', 'SEQ Figure \\r 7.5', 'SEQ Figure \\r -', 'SEQ Figure \\r 7 \\r 8', 'SEQ Figure \\r 7 \\c', 'SEQ Figure \\r 7 \\* ARABIC'.padEnd(257), 'SEQ Figure \\c extra', 'SEQ Figure \\c \\c', 'SEQ Figure \\c \\r 7', 'SEQ Figure \\c \\* Roman', 'SEQ Figure+1 \\c', 'SEQ Figure \\c'.padEnd(257), 'SEQ Figure \\* Roman', 'SEQ Figure \\* __proto__', 'SEQ Figure \\* roman \\* ROMAN', 'SEQ Figure \\* ROMAN'.padEnd(257), 'SEQ Figure extra', 'SEQ Figure+1 \\* ARABIC', 'SEQ Figure \\* ARABIC'.padEnd(257)];
  const {fields, body} = await convert(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""));
  assert.equal(fields.length, 0);
  assert.equal(body, "Cache".repeat(instructions.length * 2));
});

for (const instruction of ["SEQ Figure \\c \\* ROMAN", "SEQ Figure \\* ROMAN \\* MERGEFORMAT", "SEQ Figure \\* arabic"])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps sequence export atomic and releases scratch storage (${mode}, ${instruction})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field(instruction, run("77"), true));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:sequence ")) {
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

for (const complex of [false, true]) it(`keeps MERGEFORMAT switch order and one counter across adjacent fields (${complex})`, async () => {
  const instructions = ['SEQ Figure \\* MERGEFORMAT', 'SEQ Table \\* ARABIC \\* MERGEFORMAT', 'SEQ Figure \\* MERGEFORMAT \\* ROMAN', 'SEQ Figure \\* ROMAN \\* MERGEFORMAT', 'SEQ Figure \\* ARABIC', 'SEQ Table \\* Arabic \\* MERGEFORMAT', 'SEQ Figure \\* MERGEFORMAT \\* arabic'];
  const body = instructions.map(instruction => field(instruction.padEnd(256), run("77") + run("88"), complex) + run(" ")).join("");
  const {fields} = await convert(body);
  assert.deepEqual(fields.map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format"), text(node)]), [
    ["Figure", "ooow:Figure+1", "1", "7788"], ["Table", "ooow:Table+1", "1", "7788"], ["Figure", "ooow:Figure+1", "1", "7788"], ["Figure", "ooow:Figure+1", "I", "7788"], ["Figure", "ooow:Figure+1", "1", "7788"], ["Table", "ooow:Table+1", "1", "7788"], ["Figure", "ooow:Figure+1", "1", "7788"]
  ]);
});
