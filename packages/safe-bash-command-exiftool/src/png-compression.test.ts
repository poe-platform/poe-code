import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { editPng, inspectPng } from "./png.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import cases from "./fixtures/png-compression.json" with { type: "json" };

const signal = new AbortController().signal;
const title = "Blue sky ".repeat(20);

function chunks(bytes: Uint8Array) {
  const result: { type: string; bytes: Uint8Array; data: Uint8Array }[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 8; offset < bytes.length;) {
    const end = offset + view.getUint32(offset) + 12;
    result.push({ type: new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8)),
      bytes: bytes.slice(offset, end), data: bytes.slice(offset + 8, end - 4) });
    offset = end;
  }
  return result;
}

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", Buffer.from(cases[0]!.input, "hex"));
  let stdout = "", stderr = "", retained = 0;
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    });
    return { ...result, stdout, stderr, fs };
  } catch (error) {
    assert.deepEqual(await readFuseFile(fs, "/image.png"), new Uint8Array(Buffer.from(cases[0]!.input, "hex")));
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    assert.equal(stdout, "");
    throw error;
  } finally { assert.equal(retained, 0); }
}

// ExifTool 13.59 recordings. Compare decoded compressed text, since valid
// DEFLATE encoders may choose different bytes for the same value.
for (const entry of cases) test(`PNG compression matches recorded ${entry.name}`, async () => {
  const result = await invoke(entry.args);
  assert.equal(result.exitCode, entry.code, result.stderr);
  assert.equal(result.stdout, entry.stdout);
  assert.equal(result.stderr, entry.stderr);
  assert.equal(Buffer.from(await readFuseFile(result.fs, "/image.png_original")).toString("hex"), entry.backup);
  const image = await readFuseFile(result.fs, "/image.png");
  const actual = chunks(image), expected = chunks(Buffer.from(entry.image, "hex"));
  assert.deepEqual(actual.map(chunk => chunk.type), expected.map(chunk => chunk.type));
  for (let index = 0; index < expected.length; index++) {
    const chunk = actual[index]!, reference = expected[index]!;
    if (chunk.type !== "zTXt") assert.deepEqual(Buffer.from(chunk.bytes), Buffer.from(reference.bytes));
    else {
      assert.equal(new TextDecoder().decode(chunk.data.subarray(0, 7)), "Title\0\0");
      assert.deepEqual(inflateSync(chunk.data.subarray(7)), inflateSync(reference.data.subarray(7)));
      assert.equal(inflateSync(chunk.data.subarray(7)).toString(), title);
    }
  }
  // Parsing also verifies chunk CRCs and the metadata read-back.
  assert.equal(inspectPng(image, { signal }).tags.find(tag => tag.name === "Title")?.value, title);
});

test("compressed PNG writes share the synchronous command path", () => {
  const entry = cases[1]!;
  const files = new Map<string, Uint8Array>([["image.png", Buffer.from(entry.input, "hex")]]);
  assert.equal(evalSyncExiftool(undefined, entry.args, path => files.get(path), (path, bytes) => {
    files.set(path, bytes); return true;
  }), entry.stdout);
  assert.equal(chunks(files.get("image.png")!).find(chunk => chunk.type === "zTXt")?.data[6], 0);
  assert.equal(Buffer.from(files.get("image.png_original")!).toString("hex"), entry.backup);
});

test("PNG compression budget failures preserve the input without backups or output", async () => {
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 },
    { maxWork: 1_000_000 }, { maxRetainedBytes: 100_000 }, { maxOutputBytes: 100 }]) {
    await assert.rejects(invoke(cases[1]!.args, { limits }), /budget/);
  }
});

test("SDK PNG compression writes UTF-8 iTXt and leaves unrelated metadata and pixels intact", async () => {
  const value = "Café 水 🌤 ".repeat(20);
  const carrier = createExiftoolArguments({ files: ["image.png"], zip: true,
    assignments: [{ name: "Title", operation: "set", value }],
  }, { signal });
  const result = await invoke(carrier.args);
  assert.equal(result.exitCode, 0, result.stderr);
  const image = await readFuseFile(result.fs, "/image.png");
  const output = chunks(image), text = output.find(chunk => chunk.type === "iTXt")!;
  assert.deepEqual([...text.data.subarray(0, 10)], [...Buffer.from("Title\0\x01\0\0\0")]);
  assert.equal(inflateSync(text.data.subarray(10)).toString(), value);
  assert.equal(inspectPng(image, { signal }).tags.find(tag => tag.name === "Title")?.value, value);
  assert.deepEqual(output.filter(chunk => chunk !== text).map(chunk => Buffer.from(chunk.bytes)),
    chunks(Buffer.from(cases[0]!.input, "hex")).map(chunk => Buffer.from(chunk.bytes)));
});

test("PNG compression respects exact cumulative limits and cancellation during encoding", () => {
  const input = new Uint8Array(Buffer.from(cases[0]!.input, "hex"));
  const assignments = [{ name: "Title", operation: "set", value: title }] as const;
  const resources = new Resources({ signal });
  const output = editPng(input, assignments, resources, undefined, true);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["output", "maxOutputBytes"]] as const) {
    assert.deepEqual(editPng(input, assignments, { signal, [limit]: resources.usage[kind] }, undefined, true), output);
    assert.throws(() => editPng(input, assignments, { signal, [limit]: resources.usage[kind] - 1 }, undefined, true), /budget/);
  }
  const shared = new Resources({ signal, maxOutputBytes: output.length * 2 - 1 });
  editPng(input, assignments, shared, undefined, true);
  assert.throws(() => editPng(input, assignments, shared, undefined, true), /output budget/);
  const controller = new AbortController(), reason = new Error("cancel compression");
  const cancelled = new Resources({ signal: controller.signal }, undefined, { reserve(bytes) {
    if (bytes >= 1024 * 1024) controller.abort(reason);
    return () => {};
  } });
  assert.throws(() => editPng(input, assignments, cancelled, undefined, true), error => error === reason);
  assert.equal(Buffer.from(input).toString("hex"), cases[0]!.input);
});
