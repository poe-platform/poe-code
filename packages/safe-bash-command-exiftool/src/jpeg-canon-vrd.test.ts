import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, inspectJpeg } from "./index.js";
import { Resources, type ResourceLimits } from "./resources.js";
import recording from "./fixtures/jpeg-canon-vrd.json" with { type: "json" };

const signal = new AbortController().signal;
const original = new Uint8Array(Buffer.from(recording[0]!.jpeg, "hex"));
const args = ["-b", "-CanonVRD", "frame.jpg"];

async function run(input: Uint8Array, argv = args, limits: Partial<ResourceLimits> = {}, commandSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/frame.jpg", input);
  const chunks: Uint8Array[] = [];
  let stderr = "", acquired = 0;
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { const bytes = await read(...args); acquired += bytes.length; return bytes; };
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args: argv,
      fs, cwd: "/", env: {}, signal: commandSignal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { result: { ...result, stdout: Buffer.concat(chunks).toString("hex"), stderr }, acquired };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/frame.jpg"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    await fs.destroy();
  }
}

// Exact binary output recorded with ExifTool 13.59, including header and footer.
for (const row of recording) test("CanonVRD matches recorded " + row.name, async () => {
  const input = new Uint8Array(Buffer.from(row.jpeg, "hex"));
  assert.deepEqual((await run(input)).result, { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

test("CanonVRD supports SDK selection and preserves ordinary dimensions", async () => {
  const typed = createExiftoolArguments({ files: ["frame.jpg"], tags: ["CanonVRD"], format: "binary" }, { signal });
  assert.equal((await run(original, [...typed.args])).result.stdout, recording[0]!.stdout);
  const dimensions = await run(original, ["-j", "-ImageWidth", "-ImageHeight", "frame.jpg"]);
  assert.deepEqual(JSON.parse(Buffer.from(dimensions.result.stdout, "hex").toString()),
    [{ SourceFile: "frame.jpg", ImageWidth: 8, ImageHeight: 8 }]);
});

test("CanonVRD requires explicit selection", async () => {
  for (const selectors of [[], ["-all"], ["-File:all"]]) {
    const { result } = await run(original, ["-j", ...selectors, "frame.jpg"]);
    assert.equal(Object.hasOwn(JSON.parse(Buffer.from(result.stdout, "hex").toString())[0], "CanonVRD"), false);
  }
  const { result } = await run(original, ["-s3", "-File:CanonVRD", "frame.jpg"]);
  assert.equal(Buffer.from(result.stdout, "hex").toString(), "(Binary data 397 bytes, use -b option to extract)\n");
});

test("CanonVRD validates header, footer and length, and leaves DR4 separate", async () => {
  const start = original.length - 397;
  for (const offset of [start, original.length - 64, original.length - 44]) {
    const input = original.slice();
    input[offset] = 255;
    const { result } = await run(input);
    assert.equal(result.stdout, "");
    if (offset === original.length - 64) assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    else { assert.equal(result.exitCode, 1); assert.match(result.stderr, /Invalid CanonVRD/); }
  }
  const dr4 = original.slice();
  new DataView(dr4.buffer).setUint32(start + 28, 0xffff00f7);
  assert.deepEqual((await run(dr4)).result, { exitCode: 0, stdout: "", stderr: "" });
  const truncated = original.subarray(0, original.length - 1);
  assert.deepEqual((await run(truncated)).result, { exitCode: 0, stdout: "", stderr: "" });
});

test("CanonVRD retains work, memory, output and cancellation checks", async () => {
  const resources = new Resources({ signal });
  inspectJpeg(original, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(original, { signal, [limit]: resources.usage[kind] - 1 }), /budget/);
    await assert.rejects(run(original, args, { [limit]: 1 }), /budget/);
  }
  assert.equal((await run(original, args, { maxOutputBytes: 397 })).result.stdout, recording[0]!.stdout);
  await assert.rejects(run(original, args, { maxOutputBytes: 396 }), /output|Output/);
  const reason = new Error("cancel CanonVRD read");
  await assert.rejects(run(original, args, {}, AbortSignal.abort(reason)), error => error === reason);
});

test("CanonVRD metadata reads preserve the trailer while skipping JPEG pixels", async () => {
  const start = original.length - 397;
  const input = new Uint8Array(1024 * 1024);
  input.set(original.subarray(0, start - 2));
  input.set(original.subarray(start - 2), input.length - 399);
  const { result, acquired } = await run(input, args, { maxRetainedBytes: 100_000, maxWork: 100_000 });
  assert.deepEqual(result, { exitCode: 0, stdout: recording[0]!.stdout, stderr: "" });
  assert.ok(acquired < 1024, "metadata reads must skip image pixels");
});
