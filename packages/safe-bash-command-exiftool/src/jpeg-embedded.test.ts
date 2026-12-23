import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments } from "./sdk.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources } from "./resources.js";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { type ResourceLimits } from "./resources.js";
import recording from "./fixtures/jpeg-embedded.json" with { type: "json" };

async function run(args: readonly string[], limits: Partial<ResourceLimits> = {}, files = recording.files) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } catch (error) {
    assert.equal(stdout, "", "resource admission must precede output");
    throw error;
  } finally {
    for (const [name, hex] of Object.entries(files)) assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(Buffer.from(hex, "hex")));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), Object.keys(files).sort());
    await fs.destroy();
  }
}

for (const row of recording.cases) test("MPF extraction matches recorded " + row.name, async () => {
  assert.deepEqual(await run(row.args), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

const signal = new AbortController().signal;
const input = Buffer.from(recording.files["image.jpg"], "hex");

test("the SDK and synchronous reader expose embedded documents", () => {
  for (const row of recording.cases) {
    assert.equal(evalSyncExiftool(undefined, row.args, () => input), row.stdout);
  }
  const carrier = createExiftoolArguments({ files: ["image.jpg"], tags: ["ISO", "Artist"], style: "short", extractEmbedded: true, groupFamily: 3 }, { signal });
  assert.equal(evalSyncExiftool(undefined, carrier.args, () => input), recording.cases[3]!.stdout);
});

test("MPF readers charge both images to the same cumulative budget", () => {
  const main = new Resources({ signal });
  const embedded = new Resources({ signal });
  inspectJpeg(input, main);
  const tags = inspectJpeg(input, embedded, true, undefined, false, true).tags;
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"]] as const) {
    assert.ok(embedded.usage[kind] > main.usage[kind]);
    assert.throws(() => inspectJpeg(input, new Resources({ signal, [limit]: main.usage[kind] }), true, undefined, false, true), /budget/);
    assert.throws(() => inspectJpeg(input, new Resources({ signal, [limit]: embedded.usage[kind] - 1 }), true, undefined, false, true), /budget/);
    assert.equal(inspectJpeg(input, new Resources({ signal, [limit]: embedded.usage[kind] }), true, undefined, false, true).tags.length,
      tags.length);
  }
});

test("embedded extraction admits work, storage and output before emitting or changing files", async () => {
  const row = recording.cases[3]!;
  const control = await run(row.args);
  assert.deepEqual(await run(row.args, { maxOutputBytes: Buffer.byteLength(row.stdout) }), control);
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxDecodedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(run(row.args, limits), /budget|bytes exceeded/);
  }
  const usage = new Resources({ signal });
  inspectJpeg(input, usage);
  await assert.rejects(run(row.args, { maxWork: usage.usage.work }), /work budget/);
});

test("MPF offsets honor either TIFF byte order and the selected document", async () => {
  const little = Buffer.from(input);
  little.set([73, 73], 10);
  // The fixture's MP TIFF starts at 10, its IFD at 18, its MP entries at 60.
  for (const offset of [12, 18, 20, 22, 32, 34, 44, 46, 72, 74, 88, 90]) little.writeUInt16LE(input.readUInt16BE(offset), offset);
  for (const offset of [14, 24, 36, 40, 48, 52, 56, 60, 64, 68, 76, 80, 84]) little.writeUInt32LE(input.readUInt32BE(offset), offset);
  assert.deepEqual(await run(recording.cases[3]!.args, {}, { "image.jpg": little.toString("hex") }),
    { exitCode: 0, stdout: recording.cases[3]!.stdout, stderr: "" });
  assert.equal((await run(["-ee", "-s3", "-Doc2:ISO", "image.jpg"])).stdout, "200\n");
});

test("MPF extraction ignores unindexed JPEG trailers", () => {
  // Remove APP2 while retaining the two JPEGs; only the primary is now indexed.
  const noIndex = Buffer.concat([input.subarray(0, 2), input.subarray(92)]);
  assert.equal(evalSyncExiftool(undefined, recording.cases[1]!.args, () => noIndex), recording.cases[0]!.stdout);
});

test("invalid MPF offsets, sizes and counts fail before any metadata is emitted", async () => {
  for (const [offset, value] of [[14, 0xffffffff], [40, 0xffffffff], [48, 0xfffffff0], [52, 0xffffffff], [68, 1], [80, 0xffffffff], [84, 0], [84, 0xffffffff]]) {
    const bytes = Buffer.from(input);
    bytes.writeUInt32BE(value!, offset!);
    const result = await run(recording.cases[1]!.args, {}, { "image.jpg": bytes.toString("hex") });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /MPF/);
  }
  const truncated = input.subarray(0, -2);
  assert.throws(() => inspectJpeg(truncated, { signal }, true, undefined, false, true), /MPF image range/);
});
