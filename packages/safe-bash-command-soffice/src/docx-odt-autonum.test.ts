import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-autonum/expected.json" with {type: "json"};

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
// ARABIC/arabic retain the default format (no style:num-format), unlike Arabic.
// ODT retains literal 91/92/93 formulas and empty presentations. Actual reference
// ODT reload displays those values; changing only the first formula to ooow:3+4
// displays 7/92/93. DOCX reload restores SEQ AutoNr. No live oracle runs in CI.
// Lowercase roman retains format i: recorded reload displays xci/xcii/xciii;
// editing only the first formula to ooow:3+4 displays vii/xcii/xciii.
// ALPHABETIC/alphabetic retains A/a: reload displays CM/CN/CO or cm/cn/co;
// changing only the first formula to ooow:3+4 displays G/CN/CO or g/cn/co.
// Single MERGEFORMAT retains the default format with no style:num-format.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl.cxx handleAutoNum attaches all three aliases to AutoNr.
for (const reference of references) it(`preserves editable body AUTONUM sequences: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-autonum/${reference.name}.docx`, import.meta.url)));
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
    const root = parseXml(decode(entries.get("content.xml")), {retainContent: true});
    const nodes = [...elements(root)], container = nodes.find(node => node.name === "office:text")!;
    const fields = nodes.filter(node => node.name === "text:sequence");
    assert.deepEqual(fields.map(node => ({name: attr(node, "text:name"), formula: attr(node, "text:formula"), format: attr(node, "style:num-format") ?? null, cache: text(node)})), reference.fields);
    assert.deepEqual(nodes.filter(node => node.name === "text:sequence-decl").map(node => [attr(node, "text:name"), attr(node, "text:display-outline-level")]), [["AutoNr", "0"]]);
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.equal(text(container), "Decision:  End.Decision:  End.Decision:  End.Body page two.");
    assert.ok(nodes.some(node => attr(node, "fo:break-before") === "page"));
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
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
async function convert(body: string) {
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const root = parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  return {nodes, fields: nodes.filter(node => node.name === "text:sequence"), body: text(nodes.find(node => node.name === "office:text")!)};
}

for (const format of ["ROMAN", "ARABIC", "arabic"])
for (const complex of [false, true]) it(`streams split AUTONUM caches without rounding and preserves closure formatting (${format}, ${complex})`, async () => {
  const cache = "9".repeat(16383) + '1 & <2> " Ω\t\n';
  const {nodes, fields, body} = await convert(run("Before ") + field(`AUTONUM \\* ${format}`.padEnd(256), run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), '<w:i/><w:color w:val="663399"/>'), complex) + field("AUTONUMLGL", run("92"), complex) + field("AUTONUMOUT", run("93"), complex) + field('SEQ Figure \\r 7 \\* ARABIC', run("Old"), complex) + run(" After"));
  assert.deepEqual(fields.map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format"), text(node)]), [
    ["AutoNr", `ooow:${cache}`, format === "ROMAN" ? "I" : undefined, ""], ["AutoNr", "ooow:92", undefined, ""], ["AutoNr", "ooow:93", undefined, ""], ["Figure", "ooow:7", "1", "Old"]]);
  assert.equal(body, "Before Old After");
  assert.deepEqual(nodes.filter(node => node.name === "text:sequence-decl").map(node => attr(node, "text:name")), ["AutoNr", "Figure"]);
  const span = nodes.find(node => node.children.includes(fields[0]!))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:font-weight"), complex ? "bold" : "normal");
  assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
  assert.equal(attr(properties, "fo:color"), complex ? "#224466" : "#663399");
});

for (const complex of [false, true]) it(`keeps unsupported and oversized AUTONUM instructions opaque (${complex})`, async () => {
  const instructions = ['AUTONUM \\* Alphabetic', 'AUTONUM \\* ALPHABETIC extra', 'AUTONUM \\* ALPHABETIC'.padEnd(257), 'AUTONUM \\* ArAbIc', 'AUTONUM \\* MERGEFORMAT \\* ROMAN', 'AUTONUM \\* ROMAN \\* MERGEFORMAT', 'AUTONUM \\* MERGEFORMAT'.padEnd(257), 'AUTONUM extra', 'AUTONUM \\*', 'AUTONUM \\* ROMAN extra', 'AUTONUM \\r 7', 'AUTONUM \\* UNKNOWN', 'AUTONUM'.padEnd(257)];
  const {fields, body} = await convert(instructions.map(instruction => field(instruction, run("Cache"), complex)).join(""));
  assert.equal(fields.length, 0);
  assert.equal(body, "Cache".repeat(instructions.length));
});

it("omits AUTONUM TXT results while RTF keeps empty editable fields", async () => {
  const input = document(field('AUTONUM \\* ROMAN', run("91"), false) + field("AUTONUMLGL", run("92"), true));
  for (const format of ["txt", "rtf"]) {
    const files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = decode(files.get(`/source.${format}`));
    if (format === "txt") {
      assert.equal(output, "\n");
    } else {
      assert.ok(!output.includes("91") && !output.includes("92"));
      assert.equal(output.split("SEQ AutoNr").length - 1, 2);
    }
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps AUTONUM formula export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field("AUTONUM \\* MERGEFORMAT", run("91"), true));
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
