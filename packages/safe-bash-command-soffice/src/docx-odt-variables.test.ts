import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-variables/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  assert.equal(nodes.filter(node => node.name === "text:user-field-get").length, 0);
  const body = nodes.find(node => node.name === "office:text")!;
  const declarations = nodes.filter(node => node.name === "text:user-field-decl");
  if (declarations.length) assert.equal(body.children[0]!.name, "text:user-field-decls");
  return {declarations: declarations.map(node => ({name: attr(node, "text:name"), value: attr(node, "office:string-value"), type: attr(node, "office:value-type")})),
    paragraphs: nodes.filter(node => node.name === "text:p").map(text)};
}

it("retains unused DOCX variables from the recorded WASM field-free control", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-variables/unused-variables.docx", import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/output/input.odt");
    assert.deepEqual(inspect(output), {declarations: reference.declarations, paragraphs: reference.paragraphs});
    // Rereading must recover both settings variables, including the unused one.
    const files = new Map([["/output.odt", output]]);
    const reread = await runSofficeCli(["--convert-to", "docx", "/output.odt"], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    const settings = parseXml(decode(readZipArchiveEntries(files.get("/output.docx")!).get("word/settings.xml")));
    assert.deepEqual([...elements(settings)].filter(node => node.name === "w:docVar").map(node => ({name: attr(node, "w:name"), value: attr(node, "w:val")})),
      reference.declarations.map(({name, value}) => ({name, value})));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.odt"]);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
function document(variables?: {name: string; value: string}[]) {
  return createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Plain text.</w:t></w:r></w:p></w:body></w:document>'),
    ...(variables ? {"word/settings.xml": encode(`<s:settings xmlns:s="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><s:docVars>${variables.map(({name, value}) => `<s:docVar s:name="${escape(name)}" s:val="${escape(value)}"/>`).join("")}</s:docVars></s:settings>`)} : {})
  });
}

it("streams exact names and values, including empty, escaped and long Unicode declarations", async t => {
  const variables = [{name: '\ufeff  A&<"\t\r\n🚀  ' + "é🚀".repeat(3000), value: '\ufeff' + 'é🚀<&"\t\r\n'.repeat(3000)}, {name: "Empty", value: ""}, {name: "Case", value: "0012"}, {name: "case", value: "true"}];
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const input = document(variables), original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/input.odt")!), {declarations: variables.map(variable => ({...variable, type: "string"})), paragraphs: ["Plain text."]});
  assert.deepEqual(input, original);
});

for (const variables of [undefined, []]) it(`keeps documents with ${variables ? "empty" : "absent"} settings declarations field-free`, async () => {
  const files = new Map([["/input.docx", document(variables)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/input.odt")!), {declarations: [], paragraphs: ["Plain text."]});
});

for (const failure of ["cancellation", "storage", "output limit"] as const)
it(`preserves source and existing output and cleans scratch storage on ${failure}`, async t => {
  const input = document(reference.declarations), previous = encode("existing ODT"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const scratch = new Set<unknown>(), write = PagedStorage.prototype.write;
  let stderr = "";
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes('<text:user-field-decl office:value-type="string"')) {
      injected = true;
      await this.prepare();
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("variable storage failed");
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", previous);
    const conversion = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: backing, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    if (failure === "storage") {
      assert.equal((await conversion).exitCode, 1);
      assert.ok(stderr.includes("variable storage failed"));
    } else await assert.rejects(conversion, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
