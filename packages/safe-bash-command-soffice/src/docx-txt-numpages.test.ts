import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-txt-numpages/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, filterOptions: UTF8.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-txt-numpages/${name}.docx`, import.meta.url)));

for (const reference of references) for (const filter of ["Text", "Text (encoded)"])
it(`evaluates DOCX NUMPAGES without changing other text (${reference.name}, ${filter})`, async () => {
  const bytes = input(reference.name), original = bytes.slice();
  assert.equal(hash(bytes), reference.inputSHA256);
  assert.equal(hash(encode(reference.text)), reference.outputSHA256);
  const expected = reference.text;
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", bytes);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", `txt:${filter}:UTF8`, "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/output/input.txt"), encode(expected));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const route of ["file", "async"] as const) it(`evaluates encoded NUMPAGES through ${route}`, async () => {
  const bytes = input("docx-count-two"), expected = encode(references[1]!.text);
  const args = ["--convert-to", "txt:Text (encoded):UTF8", "/input.docx"];
  if (route === "async") {
    const files = new Map([["/input.docx", bytes]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.txt"), expected);
    return;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", bytes);
    const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), expected);
  } finally {await fs.destroy();}
});

it("keeps synchronous encoded literal text unchanged", () => {
  const files = new Map([["/input.docx", input("count-literal99")]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode(references[4]!.text));
});

for (const mode of ["success", "storage failure", "cancel", "output limit"] as const)
it(`keeps encoded NUMPAGES output bounded and atomic (${mode})`, async t => {
  const bytes = input("docx-count-two"), saved = encode("previous output"), expected = encode(references[1]!.text);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const write = PagedStorage.prototype.write;
  let reached = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, chunk: Uint8Array) {
    assert.ok(chunk.length <= 16384);
    if (new TextDecoder().decode(chunk).includes("Body page: 2")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, chunk);
  });
  try {
    await writeFuseFile(fs, "/input.docx", bytes);
    await writeFuseFile(fs, "/input.txt", saved);
    let stderr = "";
    const pending = runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (mode === "success") assert.equal((await pending).exitCode, 0, stderr);
    else if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(stderr.includes(mode), stderr);
    } else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), mode === "success" ? expected : saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), bytes);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await fs.destroy();}
});

for (const name of ["docx-count-two", "count-complex-two"]) for (const filter of ["Text", "Text (encoded)"])
it(`rejects synchronous NUMPAGES evaluation without publishing a stale cache (${name}, ${filter})`, () => {
  const bytes = input(name), saved = encode("previous output");
  const files = new Map([["/input.docx", bytes], ["/input.txt", saved]]);
  const result = runSofficeCliSync(["--convert-to", `txt:${filter}:UTF8`, "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli API"), result.stderr);
  assert.deepEqual(files.get("/input.txt"), saved);
  assert.deepEqual(files.get("/input.docx"), bytes);
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
it("expands shaded table totals using physical pages despite section numbering", async () => {
  const bytes = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p>${run("Total: ")}<w:fldSimple w:instr="NUMPAGES"><w:r><w:rPr><w:shd w:fill="ffff00"/></w:rPr><w:t>99</w:t></w:r></w:fldSimple>${run(" literal 99")}</w:p></w:tc></w:tr></w:tbl><w:p><w:pPr><w:pageBreakBefore/></w:pPr>${run("Second")}</w:p><w:sectPr><w:pgNumType w:start="5"/></w:sectPr></w:body></w:document>`)});
  const files = new Map([["/input.docx", bytes]]);
  const result = await runSofficeCli(["--convert-to", "txt:Text:UTF8", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode("\ufeffTotal: 2 literal 99\nSecond\n"));
});

it("resolves totals after automatic pagination grows to two digits", async () => {
  const paragraph = `<w:p>${run("Total: ")}<w:fldSimple w:instr="NUMPAGES">${run("99")}</w:fldSimple></w:p>`;
  const bytes = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph.repeat(10)}<w:sectPr><w:pgSz w:w="6000" w:h="600"/><w:pgMar w:top="100" w:bottom="100" w:left="100" w:right="100"/></w:sectPr></w:body></w:document>`)});
  const files = new Map([["/input.docx", bytes]]);
  const result = await runSofficeCli(["--convert-to", "txt:Text:UTF8", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode("\ufeff" + "Total: 10\n".repeat(10)));
});
