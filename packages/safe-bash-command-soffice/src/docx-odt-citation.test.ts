import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-citation/expected.json" with {type: "json"};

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
  return {nodes, fields: nodes.filter(node => node.name === "text:bibliography-mark"), body: text(nodes.find(node => node.name === "office:text")!)};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The book/article/web/stale-cache
// DOCX inputs are byte-identical. Expected marks come from their WASM ODT rereads.
for (const reference of references) it(`retains CITATION objects: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-citation/${reference.file}`, import.meta.url)));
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
    const {nodes, fields, body} = inspect(await readFuseFile(fs, "/output/source.odt"));
    assert.deepEqual(fields.map(field => ({attributes: Object.fromEntries(field.attributes.map(attribute => [attribute.name.slice(5), attribute.value])), cache: text(field)})), reference.fields);
    assert.equal(body, reference.body);
    for (const field of fields) {
      assert.equal(field.children.length, 0);
      const span = nodes.find(node => node.name === "text:span" && node.children.includes(field))!;
      const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
      const properties = style.children.find(node => node.name === "style:text-properties")!;
      assert.equal(attr(properties, "fo:font-size"), "12pt");
    }
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string) {
  return `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText xml:space="preserve">${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:i/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`;
}
async function convert(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return inspect(files.get("/source.odt")!);
}

it("keeps split citation caches bounded, escaped, independently placed and styled", async () => {
  const cache = "a".repeat(16383) + "🚀 & <notes>";
  const instruction = ' CITATION  "R&D" ';
  const {nodes, fields, body} = await convert(run("Before", "<w:b/>") + field(instruction, run(cache.slice(0, 100)) + run(cache.slice(100))) + field(' CITATION "Next"', run("Other")) + run("After", "<w:b/>"));
  assert.equal(fields.length, 2);
  assert.equal(attr(fields[0]!, "text:identifier"), instruction);
  assert.equal(attr(fields[0]!, "text:title"), cache);
  assert.equal(text(fields[0]!), cache);
  assert.equal(attr(fields[1]!, "text:title"), "Other");
  assert.equal(body, `Before${cache}OtherAfter`);
  for (const label of ["Before", "After"]) {
    const span = nodes.find(node => node.name === "text:span" && text(node) === label)!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, "fo:font-weight"), "bold");
  }
  for (const field of fields) {
    assert.equal(field.children.length, 0);
    const span = nodes.find(node => node.name === "text:span" && node.children.includes(field))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, "fo:font-style"), "italic");
  }
});

it("retains an empty citation and leaves oversized instructions opaque", async () => {
  const {fields, body} = await convert(field(' CITATION "Empty"', run("")) + field(' CITATION "Large"'.padEnd(257), run("Cache")) + run("After"));
  assert.equal(fields.length, 1);
  assert.equal(attr(fields[0]!, "text:title"), "");
  assert.equal(text(fields[0]!), "");
  assert.equal(body, "CacheAfter");
});

it("retains simple citations through the same field contract", async () => {
  const {fields, body} = await convert(`<w:fldSimple w:instr=" CITATION &quot;First&quot;">${run("Title")}</w:fldSimple><w:fldSimple w:instr=" CITATION &quot;Empty&quot;"/>` + run("After"));
  assert.deepEqual(fields.map(field => [attr(field, "text:identifier"), attr(field, "text:title"), text(field)]), [
    [' CITATION "First"', "Title", "Title"], [' CITATION "Empty"', "", ""]
  ]);
  assert.equal(body, "TitleAfter");
});

for (const cancel of [false, true]) it(`keeps citation export atomic and releases scratch storage (${cancel ? "cancel" : "write failure"})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("citation write failed");
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-citation/book.docx", import.meta.url)));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<text:bibliography-mark")) {
      reached = true;
      if (cancel) controller.abort(failure);
      else throw failure;
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (cancel) await assert.rejects(pending, error => error === failure);
    else {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(failure.message), diagnostic);
    }
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
  } finally {await backing.destroy();}
});
