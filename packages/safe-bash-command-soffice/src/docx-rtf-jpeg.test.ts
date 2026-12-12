import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const source = new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-inline-jpeg.docx", import.meta.url)));
const parts = readZipArchiveEntries(source);
const [mediaPath, jpeg] = [...parts].find(([name]) => name.startsWith("word/media/"))!;
function document(image: Uint8Array) {
  return createStoredZipArchive(Object.fromEntries(new Map(parts).set(mediaPath, image)));
}
async function convert(input: Uint8Array, route = "command", signal = new AbortController().signal, maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous output");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.rtf", previous);
  let error = "";
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/", "/input.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {error += decode(bytes);}};
  const run = () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal, stdout, stderr})
    : createSofficeCommand({limits: maxOutputBytes === undefined ? {} : {maxOutputBytes}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal, stdin: toByteSource(""), stdout, stderr});
  return {fs, previous, run, error: () => error};
}

// The fixture omits unused styles and metadata; its document and JPEG are unchanged.
// LibreOffice WASM 2.7.2 preserves the fixture's 666 compressed bytes in jpegblip.
for (const route of ["command", "file"]) it(`DOCX RTF retains JPEG bytes, extent and editable surrounding text (${route})`, async () => {
  const {fs, run, error} = await convert(source, route);
  try {
    assert.equal((await run()).exitCode, 0, error());
    const rtf = decode(await readFuseFile(fs, "/input.rtf"));
    const picture = "{\\pict\\jpegblip\\picw40\\pich40\\picwgoal720\\pichgoal720 " + Buffer.from(jpeg).toString("hex") + "}";
    assert.ok(rtf.includes(picture));
    assert.ok(rtf.indexOf("Before") < rtf.indexOf(picture));
    assert.ok(rtf.indexOf("After") > rtf.indexOf(picture));
    assert.equal(rtf.split("\\pict").length, 2);
    assert.equal(rtf.split("\\pard").length, 4);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
  } finally {await fs.destroy();}
});

for (const [name, image] of [
  ["missing end marker", jpeg.subarray(0, jpeg.length - 2)],
  ["truncated scan", Buffer.concat([jpeg.subarray(0, jpeg.length - 20), jpeg.subarray(-2)])],
  ["invalid frame", Uint8Array.of(255, 216, 255, 217)],
  ["unsupported image", Uint8Array.of(0, 1, 2, 3)]
] as const) it(`DOCX RTF rejects ${name} without replacing output or source`, async () => {
  const input = document(image), {fs, previous, run} = await convert(input);
  try {
    assert.equal((await run()).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});

for (const mode of ["complete", "cancel decode", "cancel output", "output budget"] as const) it(`DOCX RTF streams a large JPEG with bounded reads: ${mode}`, async t => {
  // Legal APP segments cross both the storage window and hex-output chunk size.
  const segment = new Uint8Array(60004); segment.set([255, 239, 234, 98]);
  const large = Buffer.concat([jpeg.subarray(0, 2), segment, segment, jpeg.subarray(2)]);
  const input = document(large), controller = new AbortController();
  const {fs, previous, run, error} = await convert(input, "command", controller.signal, mode === "output budget" ? 20000 : undefined);
  const read = PagedStorage.prototype.read, append = PagedStorage.prototype.append;
  let largestRead = 0, largestAppend = 0, cancelled = false;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length);
    const bytes = await read.call(this, position, length);
    if (mode === "cancel decode" && length === 4096 && bytes[0] === 255 && bytes[1] === 216) {
      cancelled = true; controller.abort(new Error("cancel JPEG decode"));
    }
    return bytes;
  });
  t.mock.method(PagedStorage.prototype, "append", async function (this: PagedStorage, bytes: Uint8Array) {
    largestAppend = Math.max(largestAppend, bytes.length);
    if (mode === "cancel output" && decode(bytes.subarray(0, 12)) === "ffd8ffefea62") {
      cancelled = true; controller.abort(new Error("cancel JPEG output"));
    }
    return append.call(this, bytes);
  });
  try {
    if (mode.startsWith("cancel")) {
      await assert.rejects(async () => run(), /cancel JPEG/);
      assert.ok(cancelled);
    } else if (mode === "output budget") {
      assert.equal((await run()).exitCode, 1);
      assert.ok(error().includes("outputBytes limit exceeded"), error());
    } else {
      assert.equal((await run()).exitCode, 0, error());
      assert.ok(decode(await readFuseFile(fs, "/input.rtf")).includes(large.toString("hex")));
    }
    if (mode !== "complete") assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.ok(largestRead <= 65536, `largest read: ${largestRead}`);
    assert.ok(largestAppend <= 65536, `largest append: ${largestAppend}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});
