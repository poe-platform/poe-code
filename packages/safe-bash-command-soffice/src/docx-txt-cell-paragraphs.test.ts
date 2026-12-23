import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import references from "./fixtures/docx-txt-cell-paragraphs.json" with {type: "json"};

// Exact TXT bytes recorded with @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, filterOptions: UTF8.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

for (const filter of ["Text", "Text (encoded)"])
for (const reference of references) it(`preserves DOCX cell paragraph boundaries (${reference.name}, ${filter})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-txt-cell-paragraphs/${reference.name}.docx`, import.meta.url)));
  const original = input.slice(), expected = encode(reference.text);
  assert.equal(hash(input), reference.inputSHA256);
  assert.equal(hash(expected), reference.outputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", `txt:${filter}:UTF8`, "--outdir", "/output", "/input.docx"]),
      stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/output/input.txt"), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

it("preserves DOCX cell paragraphs in synchronous text export", () => {
  const reference = references.find(reference => reference.name === "table-empty-paragraph")!;
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-txt-cell-paragraphs/${reference.name}.docx`, import.meta.url)));
  const files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text:UTF8", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode(reference.text));
});

for (const mode of ["success", "storage failure", "cancel", "output limit"] as const)
it(`keeps paragraph-separated cell output bounded and atomic (${mode})`, async t => {
  const reference = references.find(reference => reference.name === "table-empty-paragraph")!;
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-txt-cell-paragraphs/${reference.name}.docx`, import.meta.url)));
  const backing = createMemoryFuseFileSystem(), saved = encode("previous output");
  const controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  let reached = false, stderr = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes) === "Second") {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.txt", saved);
    const pending = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: encode(reference.text).length - 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "txt:Text:UTF8", "/input.docx"]),
      stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (mode === "success") assert.equal((await pending).exitCode, 0, stderr);
    else if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(stderr.includes(mode), stderr);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.txt"), mode === "success" ? encode(reference.text) : saved);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await backing.destroy();}
});
