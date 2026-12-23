import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-encoded-page/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, filterOptions: UTF8.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-encoded-page/${name}.docx`, import.meta.url)));

for (const reference of references) for (const filter of ["Text", "Text (encoded)"])
it(`evaluates DOCX PAGE without changing other text (${reference.name}, ${filter})`, async () => {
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
    const output = await readFuseFile(fs, "/output/input.txt");
    // NUMPAGES has separate coverage; accept its retained cache or evaluated total.
    if (reference.name === "mixed-page-count-two")
      assert.deepEqual(encode(new TextDecoder("utf-8", {ignoreBOM: true}).decode(output).replaceAll(" of 99", " of 2")), encode(expected));
    else assert.deepEqual(output, encode(expected));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const route of ["file", "async"] as const) it(`evaluates encoded PAGE through ${route}`, async () => {
  const bytes = input("body-page-start-5"), expected = encode(references[1]!.text);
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
  const files = new Map([["/input.docx", input("docx-page-literal99")]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode(references[3]!.text));
});

for (const mode of ["success", "storage failure", "cancel", "output limit"] as const)
it(`keeps encoded PAGE output bounded and atomic (${mode})`, async t => {
  const bytes = input("body-page-start-5"), saved = encode("previous output"), expected = encode(references[1]!.text);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const write = PagedStorage.prototype.write;
  let reached = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, chunk: Uint8Array) {
    assert.ok(chunk.length <= 16384);
    if (new TextDecoder().decode(chunk).includes("Body page: 5")) {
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

it("rejects synchronous PAGE evaluation without publishing a stale cache", () => {
  const bytes = input("body-page-start-5"), saved = encode("previous output");
  const files = new Map([["/input.docx", bytes], ["/input.txt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli API"), result.stderr);
  assert.deepEqual(files.get("/input.txt"), saved);
  assert.deepEqual(files.get("/input.docx"), bytes);
});

for (const [options, expected] of [
  ["UTF8,CRLF", encode("\uFEFFBody page: 5\r\n\r\nBody page: 6\r\n")],
  ["MS_1252,CR", encode("Body page: 5\r\rBody page: 6\r")],
  ["UNICODE,LF", new Uint8Array(Buffer.from(references[1]!.text, "utf16le"))]
] as const) it(`encodes the evaluated page numbers using ${options}`, async () => {
  const files = new Map([["/input.docx", input("body-page-start-5")]]);
  const result = await runSofficeCli(["--convert-to", `txt:Text (encoded):${options}`, "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), expected);
});
