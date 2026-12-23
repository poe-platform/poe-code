import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numwords/${name}.docx`, import.meta.url)));

// Recorded Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten: direct TXT uses the initial statistic 0,
// including with app.xml Words=123/Characters=456; it does not update layout.
for (const [name, sha256] of [
  ["numwords-simple", "40261a8743748266c4494bfd2db8864636e7a8adcf75f384ca417bd2212066c6"],
  ["numwords-complex", "2861f228f97c11f2c9af6eed8c4f19d24d54c0d039ba3bdbde36f7ec69f00fae"],
  ["numwords-qualified-metadata", "592b38428349dc0507445814cb8bfd8dd09b301098432f65bdac16513dd05edd"]
]) it(`exports recorded NUMWORDS TXT bytes through the public command (${name})`, async () => {
  const input = fixture(name!);
  assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/output/input.txt"), encode("\ufeffOne two three.\nCount: 0\n"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const name of ["numwords-simple", "numwords-complex"]) it(`rejects synchronous NUMWORDS TXT without publishing a stale cache (${name})`, () => {
  const input = fixture(name), saved = encode("previous TXT");
  const files = new Map([["/input.docx", input], ["/input.txt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "txt", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("DOCX NUMWORDS text conversion requires the asynchronous runSofficeCli API"), result.stderr);
  assert.deepEqual(files.get("/input.txt"), saved);
  assert.deepEqual(files.get("/input.docx"), input);
});

it("expands NUMWORDS through the file SDK with explicit encoded text options", async () => {
  const input = fixture("numwords-complex"), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8,CRLF", "/input.docx"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), encode("\ufeffOne two three.\r\nCount: 0\r\n"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string) => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 3))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(3))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}

for (const complex of [false, true]) it(`expands independent NUMWORDS once and preserves literal and page fields (${complex})`, async () => {
  const body = run("Before ") + field(" numwords ", run("stale ") + run("77"), complex)
    + field("NUMWORDS", "", complex) + run(" After|")
    + ["NUMCHARS EXTRA", "UNKNOWN", "NUMWORDS EXTRA", "NUMWORDS \\* ROMAN", "NUMWORDS".padEnd(257)]
      .map(instruction => field(instruction, run("77|"), complex)).join("")
    + field("NUMWORDS".padEnd(256), run("77"), complex) + run("|")
    + field("PAGE", run("77"), complex) + run("|") + field("NUMPAGES", run("77"), complex);
  const input = document(body), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode("\ufeffBefore 00 After|" + "77|".repeat(5) + "0|1|1\n"));
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const complex of [false, true]) it(`discards large NUMWORDS caches with bounded storage (${complex})`, async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const input = document(run("Before ") + field("NUMWORDS", run("é🙂".repeat(12000)), complex) + run(" After"));
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode("\ufeffBefore 0 After\n"));
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps NUMWORDS TXT atomic and releases storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("numwords-complex"), saved = encode("previous TXT"), scratch = new Set<unknown>();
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
