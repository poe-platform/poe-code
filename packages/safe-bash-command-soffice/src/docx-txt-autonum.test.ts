import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-txt-autonum.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
// Actual TXT bytes recorded with @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// All aliases and explicit Arabic/ROMAN omit their body results, preserving
// the UTF-8 BOM, both surrounding spaces, paragraph LFs and page-two text.
// Headers/footers remain omitted. Reuse the identical ODT regression inputs.
// Explanatory source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl.cxx 6698–6720 and 7702–7705 attaches aliases to AutoNr.
// ascatr.cxx 130–135 exports ExpandField; expfld.cxx 829–840 returns the
// sequence presentation. Source attribution is not exact-build attestation.
// No live oracle runs in CI.
for (const reference of references) it(`matches recorded AUTONUM TXT bytes: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${reference.fixture}`, import.meta.url)));
  assert.equal(hash(input), reference.inputSHA256);
  assert.equal(hash(encode(reference.text)), reference.outputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "txt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/output/source.txt"), encode(reference.text));
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string) => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 4))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(4))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return files.get("/source.txt")!;
}
for (const complex of [false, true]) {
  it(`omits split AUTONUM caches and keeps paragraphs and unrelated fields (${complex})`, async () => {
    const cache = run("9".repeat(16383)) + run("🚀 old") + '<w:r><w:tab/><w:br/></w:r>';
    const fields = ['SEQ Figure', 'SEQ Figure \\r -2', 'SEQ Figure \\* ROMAN', 'SEQ Figure \\* Arabic \\* MERGEFORMAT', 'MERGEFIELD Name', 'IF 1 < 2 "Yes" "No"', 'REF Target', 'TITLE', 'DOCPROPERTY Unknown', 'UNKNOWN'];
    const input = document(`<w:p>${run("Before ")}${field('AUTONUM \\* ROMAN'.padEnd(256), cache, complex)}${field('AUTONUMLGL \\* Arabic', run("92"), complex)}${run(" After")}</w:p>`
      + `<w:p>${field('AUTONUMOUT', run("93"), complex)}</w:p>`
      + `<w:p>${fields.map((instruction, index) => field(instruction, run(`[${index}]`), complex)).join("")}</w:p>`);
    assert.deepEqual(await convert(input), encode('\ufeffBefore  After\n\n' + fields.map((_, index) => `[${index}]`).join("") + '\n'));
  });
  it(`keeps unsupported and oversized AUTONUM instructions opaque (${complex})`, async () => {
    const instructions = ['AUTONUM \\* Alphabetic', 'AUTONUM \\* ALPHABETIC extra', 'AUTONUM \\* ALPHABETIC'.padEnd(257), 'AUTONUM \\* ArAbIc', 'AUTONUM \\* MERGEFORMAT \\* ROMAN', 'AUTONUM \\* ROMAN \\* MERGEFORMAT', 'AUTONUM \\* MERGEFORMAT'.padEnd(257), 'AUTONUM extra', 'AUTONUMLGL extra', 'AUTONUMOUT extra', 'AUTONUM \\*', 'AUTONUM \\* ROMAN extra', 'AUTONUM \\r 7', 'AUTONUM \\* UNKNOWN', 'AUTONUM'.padEnd(257)];
    assert.deepEqual(await convert(document(`<w:p>${instructions.map(instruction => field(instruction, run("Cache"), complex)).join("")}</w:p>`)), encode('\ufeff' + 'Cache'.repeat(instructions.length) + '\n'));
  });
  it(`keeps PAGE evaluation adjacent to an omitted AUTONUM result (${complex})`, async () => {
    assert.deepEqual(await convert(document(`<w:p>${field('AUTONUM', run("91"), complex)}${field('PAGE', run("99"), complex)}${run(" after")}</w:p>`)), encode('\ufeff1 after\n'));
  });
}

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps TXT AUTONUM export atomic and releases bounded scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-autonum/autonum-simple-MERGEFORMAT.docx", import.meta.url)));
  const saved = encode("previous TXT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes) === "Decision: ") {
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
      ...(mode === "output limit" ? {limits: {maxOutputBytes: encode(references[0]!.text).length - 1}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError && error.message === "Output byte limit exceeded" : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.txt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.txt"]);
  } finally {await backing.destroy();}
});
