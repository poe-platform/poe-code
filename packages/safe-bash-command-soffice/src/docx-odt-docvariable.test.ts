import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-docvariable/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const nodes = (bytes: Uint8Array, part: string) => [...elements(parseXml(decode(readZipArchiveEntries(bytes).get(part)), {retainContent: true}))];
const input = (parts: Record<string, string>) => createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, encode(value)])));
const sorted = (values: {name: string | undefined; value: string | undefined}[]) => values.sort((a, b) => a.name!.localeCompare(b.name!));

for (const expected of reference.cases) it(`keeps editable DOCVARIABLE identity and declaration linkage: ${expected.id}`, async () => {
  const source = input(expected.parts), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/output/input.odt"), content = nodes(output, "content.xml");
    assert.deepEqual(content.filter(node => node.name === "text:user-field-get").map(node => ({name: attr(node, "text:name"), value: node.text})), expected.fields);
    assert.deepEqual(sorted(content.filter(node => node.name === "text:user-field-decl").map(node => ({name: attr(node, "text:name"), value: attr(node, "office:string-value")}))), sorted([...expected.declarations]));
    if (expected.id === "body-complex-case-variant") {
    const files = new Map([["/input.odt", output]]);
    const reread = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    assert.deepEqual(nodes(files.get("/input.docx")!, "word/document.xml").filter(node => node.name === "w:instrText").map(node => node.text.trim()), expected.fields.map(field => `DOCVARIABLE ${field.name}`));
    // Only the declaration changes: the editable get-field must resolve it on reread.
    const parts = readZipArchiveEntries(output), name = expected.fields[0]!.name;
    const xml = decode(parts.get("content.xml"));
    const declaration = content.find(node => node.name === "text:user-field-decl" && attr(node, "text:name") === name)!;
    parts.set("content.xml", encode(xml.replace(`office:string-value="${attr(declaration, "office:string-value")}"`, 'office:string-value="Revised plan"')));
    files.set("/input.odt", createStoredZipArchive(Object.fromEntries(parts)));
    const edited = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
    assert.equal(edited.exitCode, 0, edited.stderr);
    assert.ok(nodes(files.get("/input.docx")!, "word/document.xml").some(node => node.name === "w:t" && node.text === "Revised plan"));
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.odt"]);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string) => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(name: string, cache: string[], complex: boolean) {
  const instruction = `DOCVARIABLE "${name.replaceAll('"', '\\"')}"`;
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache.map(run).join("")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache.map(run).join("")}</w:fldSimple>`;
}
function document(body: string, variables?: {name: string; value: string}[]) {
  return input({"word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`,
    ...(variables ? {"word/settings.xml": `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docVars>${variables.map(({name, value}) => `<w:docVar w:name="${escape(name)}" w:val="${escape(value)}"/>`).join("")}</w:docVars></w:settings>`} : {})});
}

it("retains empty and split caches, escapes names, and streams declaration values", async t => {
  const long = "é🚀<&\"\t\r\n".repeat(3000), name = 'A & "B"\tC';
  const variables = [{name, value: long}, {name: "Empty", value: ""}];
  const expected: {name: string; value: string}[] = [];
  let body = "";
  for (const complex of [false, true]) for (const variable of variables) {
    body += field(variable.name, complex ? ["split", " stale"] : [], complex) + run("|");
    expected.push(variable);
  }
  body += field("Missing", ["Old ", "variable"], true) + run("|") + field("EmptyMissing", [], false);
  expected.push({name: "Missing", value: "Old variable"}, {name: "EmptyMissing", value: ""});
  const source = document(body, variables), files = new Map([["/input.docx", source]]);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = nodes(files.get("/input.odt")!, "content.xml");
  assert.deepEqual(content.filter(node => node.name === "text:user-field-get").map(node => ({name: attr(node, "text:name"), value: node.text})), expected);
  assert.deepEqual(sorted(content.filter(node => node.name === "text:user-field-decl").map(node => ({name: attr(node, "text:name"), value: attr(node, "office:string-value")}))), sorted([...variables, ...expected.slice(-2)]));
  assert.deepEqual(files.get("/input.docx"), source);
});

it("synthesizes a declaration without settings and keeps malformed instructions opaque", async () => {
  const source = document(field("Missing", ["Old variable"], true) +
    ["DOCVARIABLE", 'DOCVARIABLE "unclosed', `DOCVARIABLE ${"a".repeat(260)}`, 'DOCVARIABLE "Missing" \\unsupported'].map(instruction => `<w:fldSimple w:instr="${escape(instruction)}">${run("opaque")}</w:fldSimple>`).join(""));
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = nodes(files.get("/input.odt")!, "content.xml");
  assert.deepEqual(content.filter(node => node.name === "text:user-field-get").map(node => node.text), ["Old variable"]);
  assert.deepEqual(content.filter(node => node.name === "text:user-field-decl").map(node => attr(node, "office:string-value")), ["Old variable"]);
  assert.equal(text(content.find(node => node.name === "text:p")!), "Old variable" + "opaque".repeat(4));
});

for (const failure of ["cancellation", "storage", "output limit"] as const)
it(`keeps source, destination and scratch cleanup on field ${failure}`, async t => {
  const source = document(field("Missing", ["Old variable"], false)), previous = encode("saved output");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let injected = false, stderr = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes('<text:user-field-get text:name=')) {
      injected = true;
      await this.prepare();
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("field storage failed");
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.odt", previous);
    const conversion = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: backing, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    if (failure === "storage") {assert.equal((await conversion).exitCode, 1); assert.ok(stderr.includes("field storage failed"), stderr);}
    else await assert.rejects(conversion, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
