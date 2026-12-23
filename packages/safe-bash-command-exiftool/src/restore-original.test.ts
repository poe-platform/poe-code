import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { Resources, type ResourceLimits } from "./resources.js";
import recording from "./fixtures/restore-original.json" with { type: "json" };

async function run(row: typeof recording.cases[number], limits: Partial<ResourceLimits> = {}, signal = new AbortController().signal, sdk = false) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(row.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex!, "hex"));
  let stdout = "", stderr = "", retained = 0, reads = 0;
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { reads++; return read(...args); };
  let result;
  let failure: unknown;
  try {
    result = await createExiftoolCommand({ limits }).execute({ command: "exiftool",
      args: sdk ? createExiftoolArguments({ files: ["image.jpg"], restoreOriginal: true }, { signal }).args : row.args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
  } catch (error) { failure = error; }
  try {
    assert.equal(retained, 0, "release all retained memory");
    assert.equal(reads, 0, "restore by renaming, without materializing image bytes");
    const files: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      files[name] = Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex");
    }
    if (failure) {
      assert.deepEqual(files, row.files, "admission failure leaves every file unchanged");
      assert.equal(stdout, "");
      assert.equal(stderr, "");
      throw failure;
    }
    return { ...result, stdout, stderr, files };
  } finally { await fs.destroy(); }
}

for (const row of recording.cases) test("restore original matches ExifTool 13.59 " + row.name, async () => {
  assert.deepEqual(await run(row), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr, files: row.outputs });
});

test("restore original admits the complete report before changing files", async () => {
  for (const row of recording.cases) {
    const size = Buffer.byteLength(row.stdout);
    assert.equal((await run(row, { maxOutputBytes: size })).exitCode, 0);
    await assert.rejects(run(row, { maxOutputBytes: size - 1 }), /output budget/);
    for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }]) await assert.rejects(run(row, limits), /budget/);
    await assert.rejects(run(row, {}, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
  }
});

test("restore original is available through the SDK and bypasses the read-only sync shortcut", async () => {
  const row = recording.cases[0]!;
  assert.deepEqual(await run(row, {}, undefined, true), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr, files: row.outputs });
  assert.equal(evalSyncExiftool(undefined, row.args, () => { throw new Error("must use the VFS mutation path"); }), undefined);
});

test("restore original checks final work and memory admission before the rename", async t => {
  const admit = Resources.prototype.admit;
  let work = 0, retained = 0;
  const spy = t.mock.method(Resources.prototype, "admit", function (this: Resources, kind: Parameters<Resources["admit"]>[0], amount: number) {
    admit.call(this, kind, amount);
    work = this.usage.work;
    retained = this.usage.retained;
  });
  const row = recording.cases[0]!;
  await run(row);
  spy.mock.restore();
  for (const limits of [{ maxWork: work - 1 }, { maxRetainedBytes: retained - 1 }]) await assert.rejects(run(row, limits), /budget/);
  assert.equal((await run(row, { maxWork: work, maxRetainedBytes: retained, maxInputBytes: 0 })).exitCode, 0);
});
