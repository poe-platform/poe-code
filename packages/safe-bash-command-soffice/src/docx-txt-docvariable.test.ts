import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-txt-docvariable.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder("utf-8", {ignoreBOM: true}).decode(value);
const input = (parts: Record<string, string>) => createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, encode(value)])));

async function convert(source: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.txt"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

for (const expected of reference.cases) it(`matches recorded DOCVARIABLE TXT (${expected.id})`, async () => {
  const output = await convert(input(expected.parts));
  assert.equal(decode(output), expected.text);
  assert.equal(createHash("sha256").update(output).digest("hex"), expected.outputSHA256);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string) => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string[], complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache.map(run).join("")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache.map(run).join("")}</w:fldSimple>`;
}
function document(body: string, variables?: {name: string; value: string}[]) {
  return input({"word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`,
    ...(variables ? {"word/settings.xml": `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docVars>${variables.map(({name, value}) => `<w:docVar w:name="${escape(name)}" w:val="${escape(value)}"/>`).join("")}</w:docVars></w:settings>`} : {})});
}

it("resolves each simple and complex field once, including empty and split caches", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const value = "\ufeffé🚀<&\"\t\r\n".repeat(2000);
  let body = "", expected = "\ufeff";
  for (const complex of [false, true]) for (const cache of [[], ["Old ", "variable"]]) {
    for (const [name, result] of [["Defined", value], ["Empty", ""], ["Missing", cache.join("")]]) {
      body += field(`DOCVARIABLE "${name}"`, cache, complex) + run("|");
      expected += result + "|";
    }
  }
  assert.equal(decode(await convert(document(body, [{name: "Defined", value}, {name: "Empty", value: ""}]))), expected + "\n");
});

it("preserves missing-variable caches without settings and leaves unrelated fields opaque", async () => {
  const instructions = ['DOCVARIABLE "Missing"', "DOCVARIABLE", 'DOCVARIABLE "unclosed', 'DOCVARIABLE "Missing" \\unsupported', 'DOCPROPERTY "Title"', 'REF "Missing"', "IF 1 = 1 yes no"];
  let body = "";
  for (const complex of [false, true]) for (const instruction of instructions)
    body += field(instruction, ["Old ", "cache"], complex) + run("|");
  assert.equal(decode(await convert(document(body))), "\ufeff" + "Old cache|".repeat(instructions.length * 2) + "\n");
});

for (const failure of ["cancellation", "storage", "output limit"] as const)
it(`keeps DOCVARIABLE TXT source, destination and scratch cleanup on ${failure}`, async t => {
  const source = document(field('DOCVARIABLE "ProjectLabel"', ["Old variable"], true), [{name: "ProjectLabel", value: "Resolved value ".repeat(2000)}]);
  const previous = encode("saved output"), fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).startsWith("Resolved value")) {
      reached = true;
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
    await writeFuseFile(fs, "/input.docx", source);
    await writeFuseFile(fs, "/input.txt", previous);
    const conversion = runSofficeFileCli(["--convert-to", "txt", "/input.docx"], {filesystem: backing, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (failure === "storage") {assert.equal((await conversion).exitCode, 1); assert.ok(diagnostic.includes("variable storage failed"), diagnostic);}
    else await assert.rejects(conversion, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await fs.destroy();}
});
