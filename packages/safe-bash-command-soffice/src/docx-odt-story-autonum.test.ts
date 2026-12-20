import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-story-autonum/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// ODT retains literal 91/92/93 formulas and empty presentations. Actual reference
// ODT reload repeats those values on both pages; changing only the first formula
// to ooow:3+4 repeats 7/92/93 on both pages. Alphabetic references retain A/a.
// Uppercase header/footer ODT rereads show CM/CN/CO on both pages; editing
// only the first formula to 3+4 shows G/CN/CO, so neither caches nor counters
// may replace these literal formulas. DOCX reload restores SEQ AutoNr.
// No live oracle runs in CI.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl.cxx handleAutoNum attaches all three aliases to AutoNr.
for (const reference of references) it(`preserves editable story AUTONUM sequences: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-autonum/${reference.name}.docx`, import.meta.url)));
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
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/output/source.odt"));
    const root = parseXml(decode(entries.get("styles.xml")), {retainContent: true});
    const body = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
    const nodes = [...elements(root)], container = nodes.find(node => node.name === `style:${reference.story}`)!;
    const fields = nodes.filter(node => node.name === "text:sequence");
    assert.deepEqual(fields.map(node => ({name: attr(node, "text:name"), formula: attr(node, "text:formula"), format: attr(node, "style:num-format") ?? null, cache: text(node)})), reference.fields);
    assert.deepEqual(nodes.filter(node => node.name === "text:sequence-decl").map(node => [attr(node, "text:name"), attr(node, "text:display-outline-level")]), [["AutoNr", "0"]]);
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.equal(text(container), reference.storyText);
    assert.equal(container.children[0]!.name, "text:sequence-decls");
    assert.deepEqual(body.filter(node => node.name === "text:sequence-decl").map(node => attr(node, "text:name")), ["AutoNr"]);
    assert.equal(body.filter(node => node.name === "text:sequence").length, 0);
    assert.equal(text(body.find(node => node.name === "office:text")!), "Body page one.Body page two.");
    assert.ok(body.some(node => attr(node, "fo:break-before") === "page"));
    const master = nodes.find(node => node.children.includes(container))!;
    assert.equal(master.name, "style:master-page");
    assert.ok(body.some(node => attr(node, "style:master-page-name") === attr(master, "style:name")));
    for (const field of fields) {
      assert.equal(field.children.length, 0);
      const span = nodes.find(node => node.children.includes(field))!;
      const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
      const properties = style.children.find(node => node.name === "style:text-properties")!;
      assert.equal(attr(properties, "fo:font-family"), "Arial");
      assert.equal(attr(properties, "fo:font-size"), "12pt");
    }
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:b/><w:color w:val="224466"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(story: string, kind = "header", body = run("Body")) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${body}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}><w:p>${story}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}
function inspect(output: Uint8Array, kind = "header") {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  const body = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  return {nodes, body, fields: nodes.filter(node => node.name === "text:sequence"), story: nodes.find(node => node.name === `style:${kind}`)!};
}

// Synthetic cases extend the recorded default stories with the already-recorded
// body format grammar; they are not additional live reference measurements.
for (const complex of [false, true]) for (const kind of ["header", "footer"])
it(`preserves story AUTONUM literal caches, formats, and closing style (${kind}, ${complex})`, async () => {
  const cache = '9007199254740993 & <2> " Ω\t\n';
  const input = document(run("Before ") +
    field('AUTONUM \\* ROMAN'.padEnd(256), run(cache.slice(0, 10), "<w:i/>") + run(cache.slice(10), "<w:b/>"), complex) +
    field('AUTONUMLGL \\* Arabic', run("92"), complex) + field("AUTONUMOUT", run("93"), complex) +
    field('SEQ Figure \\r 7 \\* roman', run("Old"), complex) + run(" After"), kind,
    field("AUTONUM", run("94"), false) + field("SEQ Figure", run("Body"), false));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, body, fields, story} = inspect(files.get("/source.odt")!, kind);
  assert.deepEqual(fields.map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format"), text(node)]), [
    ["AutoNr", `ooow:${cache}`, "I", ""], ["AutoNr", "ooow:92", "1", ""], ["AutoNr", "ooow:93", undefined, ""], ["Figure", "ooow:7", "i", "Old"]]);
  assert.equal(text(story), "Before Old After");
  for (const part of [nodes, body]) assert.deepEqual(part.filter(node => node.name === "text:sequence-decl").map(node => attr(node, "text:name")), ["AutoNr", "Figure"]);
  assert.deepEqual(body.filter(node => node.name === "text:sequence").map(node => [attr(node, "text:formula"), text(node)]), [["ooow:94", ""], ["ooow:Figure+1", "Body"]]);
  const span = nodes.find(node => node.children.includes(fields[0]!))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:font-weight"), complex ? "bold" : "normal");
  assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const complex of [false, true]) it(`preserves empty and adjacent story AUTONUM formulas (${complex})`, async () => {
  const input = document(field("AUTONUM", "", complex) + field("AUTONUMLGL", run("92"), complex) + field("AUTONUMOUT", run("93"), complex));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {fields, story} = inspect(files.get("/source.odt")!);
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow:", ""], ["ooow:92", ""], ["ooow:93", ""]]);
  assert.equal(text(story), "");
});

for (const complex of [false, true]) it(`rejects unsupported and oversized story AUTONUM instructions atomically (${complex})`, async () => {
  for (const instruction of ['AUTONUM \\* MERGEFORMAT', 'AUTONUM \\* ARABIC', 'AUTONUM \\* arabic', 'AUTONUM \\* Alphabetic', 'AUTONUM \\* ALPHABETIC extra', 'AUTONUM \\* alphabetic'.padEnd(257), 'AUTONUM extra', 'AUTONUM \\*', 'AUTONUM \\* ROMAN extra', 'AUTONUM \\r 7', 'AUTONUM \\* UNKNOWN', 'AUTONUM \\* Roman', 'AUTONUM'.padEnd(257)]) {
    const input = document(field(instruction, run("91"), complex)), saved = encode("previous ODT");
    const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.odt"), saved);
  }
});

it("bounds alphabetic story AUTONUM caches before publication", async () => {
  const input = document(field("AUTONUM \\* alphabetic", run("cache ".repeat(10000)), true)), saved = encode("previous ODT");
  const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit on the page"), result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  assert.deepEqual(files.get("/source.odt"), saved);
});

for (const instruction of ["AUTONUM", "AUTONUM \\* ALPHABETIC", "AUTONUM \\* alphabetic"])
it(`keeps story AUTONUM omitted from TXT (${instruction})`, async () => {
  const input = document(field(instruction, run("91"), false));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(decode(files.get("/source.txt")).trim(), "Body");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story AUTONUM formula export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field("AUTONUM \\* ALPHABETIC", run("91"), true), "footer");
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
