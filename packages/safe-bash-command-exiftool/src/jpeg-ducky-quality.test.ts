import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import recording from "./fixtures/jpeg-ducky-quality.json" with { type: "json" };

const signal = new AbortController().signal;
async function run(args: readonly string[], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(recording.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.equal(stderr, "");
    for (const [name, hex] of Object.entries(recording.files)) assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(Buffer.from(hex, "hex")));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), Object.keys(recording.files));
    await fs.destroy();
  }
}

for (const row of recording.cases) test("Ducky Quality matches recorded " + row.name, async () => {
  assert.deepEqual(await run(row.args), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

function jpeg(records: readonly number[], marker = 0xec): Uint8Array {
  const payload = [68, 117, 99, 107, 121, ...records];
  return new Uint8Array([255, 216, 255, marker, 0, payload.length + 2, ...payload, 255, 217]);
}

test("Ducky Quality keeps the unsigned big-endian value and SDK numeric selection", () => {
  for (const value of [0, 81, 0x12345678, 0xffffffff]) {
    const input = jpeg([0, 1, 0, 4, value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255, 0, 0]);
    for (const numeric of [false, true]) {
      const carrier = createExiftoolArguments({ files: ["-"], format: "json", tags: ["Ducky:Quality"], numeric }, { signal });
      assert.deepEqual(JSON.parse(evalSyncExiftool(input, carrier.args)!), [{ SourceFile: "-", Quality: numeric ? value : value + "%" }]);
    }
    assert.equal(evalSyncExiftool(input, ["-s3", "-Ducky:Quality#", "-"]), value + "\n");
  }
});

test("Ducky records skip unknown IDs, stop at the terminator and validate lengths", () => {
  const quality = [0, 1, 0, 4, 0, 0, 0, 81];
  assert.equal(evalSyncExiftool(jpeg([0, 99, 0, 1, 42, ...quality, 0, 0]), ["-s3", "-Quality", "-"]), "81%\n");
  const wrongSignature = jpeg(quality); wrongSignature[6] = 0;
  for (const input of [wrongSignature, jpeg(quality, 0xed), jpeg([0, 0, ...quality])]) {
    assert.equal(evalSyncExiftool(input, ["-s3", "-Quality", "-"]), "");
  }
  for (const records of [[0], [0, 1, 0], [0, 1, 0, 4, 81], [0, 1, 0, 3, 0, 0, 81], [0, 99, 0, 5, 42]]) {
    assert.throws(() => inspectJpeg(jpeg(records), { signal }), /Ducky/);
  }
});

test("Ducky Quality respects work, retained bytes, decoded bytes, output and cancellation", async () => {
  const input = jpeg([0, 1, 0, 4, 0, 0, 0, 81, 0, 0]);
  const resources = new Resources({ signal });
  inspectJpeg(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget/);
  }
  const reason = new Error("cancel Ducky read");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
  const row = recording.cases[1]!;
  assert.deepEqual(await run(row.args, { maxOutputBytes: Buffer.byteLength(row.stdout) }), { exitCode: 0, stdout: row.stdout, stderr: "" });
  await assert.rejects(run(row.args, { maxOutputBytes: Buffer.byteLength(row.stdout) - 1 }), /output budget/);
});
