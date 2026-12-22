import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-formtext/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  let body = "";
  const fields: {name: string | undefined; type: string | undefined; parameters: Record<string, string>; result: string}[] = [];
  const boundaries: string[] = [];
  let start: number | undefined;
  function walk(node: XmlElement) {
    if (node.name === "field:fieldmark-start") {
      assert.equal(start, undefined);
      fields.push({name: attr(node, "text:name"), type: attr(node, "field:type"), parameters: Object.fromEntries(node.children.map(child => [attr(child, "field:name")!, attr(child, "field:value")!])), result: ""});
      boundaries.push("start");
    } else if (node.name === "field:fieldmark-separator") {start = body.length; boundaries.push("separator");}
    else if (node.name === "field:fieldmark-end") {
      assert.notEqual(start, undefined);
      fields.at(-1)!.result = body.slice(start); start = undefined; boundaries.push("end");
    } else if (node.name === "text:s") body += " ".repeat(Number(attr(node, "text:c") ?? 1));
    else if (node.name === "text:tab") body += "\t";
    else if (node.name === "text:line-break") body += "\n";
    else for (const part of node.content) {
      if (part.kind === "element") walk(part);
      else if (part.kind === "text") body += part.text;
    }
  }
  walk(root);
  assert.equal(start, undefined);
  assert.deepEqual(boundaries, fields.flatMap(() => ["start", "separator", "end"]));
  return {fields, body, root};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Independent ODT-to-DOCX rereads
// restore FORMTEXT and its name/default/help/status; editing only the result
// to Ada preserves that metadata. No live oracle or maxLength parity claim.
for (const reference of references) it(`preserves recorded ODT text form fields: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-formtext/legacy-${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {fields, body, root} = inspect(files.get("/source.odt")!);
  assert.deepEqual(fields, reference.fields.map(field => ({...field, result: reference.result})));
  assert.equal(body, `Before ${reference.result} AfterUnchanged ordinary text.`);
  if (fields.length) assert.equal(attr(root, "xmlns:field"), "urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0");
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const route of ["file", "command"] as const) it(`preserves the field through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-rtf-formtext/legacy-text.docx", import.meta.url)));
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  const signal = new AbortController().signal;
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"];
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, signal, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(inspect(await readFuseFile(fs, "/output/source.odt")).fields, references[0]!.fields.map(field => ({...field, result: "Alex"})));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(cache: string, prompt = "Recipient", instruction = "FORMTEXT") {
  return `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="${escape(prompt)}"/><w:helpText w:val="${escape(prompt)}"/><w:statusText w:val="Status"/><w:textInput><w:type w:val="regular"/><w:default w:val="Default"/></w:textInput></w:ffData></w:fldChar></w:r><w:r><w:instrText>${escape(instruction.slice(0, 4))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(4))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return files.get("/source.odt")!;
}

it("keeps empty, split and adjacent results with independent formatting and bounded metadata", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const cache = "x".repeat(16383) + "🚀 & <answer>";
  const prompt = "p".repeat(16383) + '🚀 & <name> " \t\r\n';
  const output = await convert(document(field("") + run("Before ") + field(run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"), prompt)
    + field(run("")) + field(run("Other"), "Second") + run(" After") + field("")));
  const {fields, body, root} = inspect(output);
  assert.deepEqual(fields.map(field => field.result), ["", cache, "", "Other", ""]);
  assert.equal(fields[1]!.name, prompt);
  assert.equal(fields[1]!.parameters.Help, prompt);
  assert.equal(body, `Before ${cache}Other After`);
  function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
  const nodes = [...elements(root)];
  for (const [property, content] of [["fo:font-weight", cache.slice(0, 100)], ["fo:font-style", cache.slice(100)]]) {
    const style = nodes.find(node => node.name === "style:style" && node.children.some(child => attr(child, property!) === (property === "fo:font-weight" ? "bold" : "italic")))!;
    const span = nodes.find(node => node.name === "text:span" && attr(node, "text:style-name") === attr(style, "style:name"))!;
    assert.ok(span, content);
  }
});

it("retains an entirely empty field paragraph and ignores unsupported instructions", async () => {
  assert.deepEqual(inspect(await convert(document(field("")))).fields.map(field => field.result), [""]);
  const instructions = ["FORMTEXT extra", "FORMTEXT".padEnd(257), "FORMDROPDOWN", "FORMCHECKBOX"];
  const {fields, body} = inspect(await convert(document(instructions.map(instruction => field(run("Cache"), "Recipient", instruction)).join(""))));
  assert.deepEqual(fields, []);
  assert.equal(body, "Cache".repeat(instructions.length));
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps ODT form export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field(run("Alex"))), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<field:fieldmark-start")) {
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
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
