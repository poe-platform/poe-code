import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-numchars/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numchars/${name}.docx`, import.meta.url)));

// Recorded Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten: direct TXT uses the initial statistic 0,
// including with app.xml Words=123/Characters=456, without updating layout.
for (const {name, inputSHA256} of reference.cases) it(`exports recorded NUMCHARS TXT bytes through the public command (${name})`, async () => {
  const input = fixture(name), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), inputSHA256);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/output/input.txt");
    assert.deepEqual(output, encode("\ufeffOne two three.\nCount: 0\n"));
    assert.equal(createHash("sha256").update(output).digest("hex"), "5877bb7cf8bbc4dbce983a5f2164c889e5175ea4154cd55120a653935109474b");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const name of ["simple", "complex"]) it(`rejects synchronous NUMCHARS TXT without publishing a stale cache (${name})`, () => {
  const input = fixture(name), saved = encode("previous TXT");
  const files = new Map([["/input.docx", input], ["/input.txt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "txt", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("DOCX NUMCHARS text conversion requires the asynchronous runSofficeCli API"), result.stderr);
  assert.deepEqual(files.get("/input.txt"), saved);
  assert.deepEqual(files.get("/input.docx"), input);
});

it("expands NUMCHARS through the file SDK with encoded text options", async () => {
  const input = fixture("complex"), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8,CRLF", "/input.docx"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), encode("\ufeffOne two three.\r\nCount: 0\r\n"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

const run = (value: string) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction.slice(0, 3)}</w:instrText></w:r><w:r><w:instrText>${instruction.slice(3)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
}

for (const complex of [false, true]) it(`expands NUMCHARS once with bounded reads and preserves other fields (${complex})`, async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const body = run("Before ") + field(" numchars ", run("é🙂".repeat(12000)) + run("77"), complex)
    + field("NUMCHARS", "", complex) + run(" After|")
    + ["UNKNOWN", "NUMCHARS EXTRA", "NUMCHARS \\* ROMAN", "NUMCHARS".padEnd(257)]
      .map(instruction => field(instruction, run("77|"), complex)).join("")
    + field("NUMCHARS".padEnd(256), run("77"), complex) + run("|")
    + field("NUMWORDS", run("77"), complex) + run("|")
    + field("PAGE", run("77"), complex) + run("|") + field("NUMPAGES", run("77"), complex);
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode("\ufeffBefore 00 After|" + "77|".repeat(4) + "0|0|1|1\n"));
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps NUMCHARS TXT atomic and releases storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("complex"), saved = encode("previous TXT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    await this.prepare();
    if (decode(bytes) === "0") {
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
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.txt", saved);
    const pending = runSofficeFileCli(["--convert-to", "txt", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 4}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.txt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await backing.destroy();}
});
