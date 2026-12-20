import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-ask-field/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
// Recorded actual Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0: TXT hides the ASK answer, retains both surrounding
// spaces and the Old customer REF cache, including with an Ada Lovelace default.
// Reuse the exact inputs qualified for ODT/PDF; no live reference runtime in tests.
for (const reference of references) it(`omits recorded body ASK answers in TXT: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-ask-field/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const hidden = reference.name.startsWith("hidden");
  const expected = encode("\ufeffField 1:  End.\n" + (hidden ? "" : "Field 2: Old customer End.\n") + "Body page two.\n");
  assert.equal(createHash("sha256").update(expected).digest("hex"), hidden
    ? "2b7b670d8590f51b19df243e4ad852a9176b984769ee0a5031a54476c5d0386b"
    : "bdcf68c40107c12aa79d96668e58b7b8eb2d311ea286ab55eadaf9c704f93bd4");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "txt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/output/source.txt"), expected);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string) => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}

for (const complex of [false, true]) it(`preserves visible caches and field boundaries around hidden ASK answers (${complex})`, async () => {
  const body = run("Zoë & <name> ")
    + field("REF Customer", run("Before assignment|"), complex)
    + field('ASK Customer "Prompt"', run("Grace ") + field("REF Unknown", run("Hopper"), complex), complex)
    + run("|") + field("REF Customer", run("Old customer"), complex)
    + field('ASK Customer "Next"', run("Katherine Johnson"), complex)
    + field('ASK Customer "Empty" \\d "Ada Lovelace"', "", complex)
    + field('SET Customer "New"', run("Hidden SET"), complex)
    + run("|") + field('FILLIN "Unnamed"', run("Visible answer"), complex)
    + field("REF Customer", run("Still cached"), complex)
    + ["ASK", 'ASK "" "Prompt"', 'ASK Customer "' + "x".repeat(257) + '"']
      .map(instruction => field(instruction, run("|Opaque"), complex)).join("")
    + field('ASK Customer "Valid after unsupported"', run("Grace"), complex) + run(" After");
  const input = document(body), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.txt"), encode("\ufeffZoë & <name> Before assignment||Old customer|Visible answerStill cached|Opaque|Opaque|Opaque After\n"));
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const complex of [false, true]) it(`omits large ASK answers with bounded storage (${complex})`, async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const input = document(run("Before ") + field('ASK Customer "Prompt"', run("é🙂".repeat(12000)), complex) + run(" After"));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.txt"), encode("\ufeffBefore  After\n"));
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps ASK TXT atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(run("Before") + field('ASK Customer "Prompt"', run("Grace Hopper"), true)
    + field("REF Customer", run("Old customer"), true));
  const saved = encode("previous TXT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    await this.prepare();
    if (decode(bytes) === "Before") {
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
    await writeFuseFile(backing, "/source.txt", saved);
    const pending = runSofficeFileCli(["--convert-to", "txt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 4}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.txt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.txt"]);
  } finally {await backing.destroy();}
});
