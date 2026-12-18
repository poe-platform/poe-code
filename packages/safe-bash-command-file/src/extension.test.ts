import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncFile } from "./index.js";
import { fixtures } from "./fixtures.js";
import { proxyFs, run } from "./helpers.js";

const png = fixtures.find(value => value.name === "png")!.bytes;

test("extension uses detected PNG content regardless of the filename", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/blob.dat", png);
  const result = await run(["-b", "--extension", "/blob.dat"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "png\n");
  assert.equal(result.stderr, "");
  assert.equal(evalSyncFile(undefined, ["-b", "--extension", "/blob.dat"], () => png), "png\n");
});

test("extension does not infer PNG from filenames or incomplete signatures", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const bytes of [Buffer.from("hello\n"), png.subarray(0, 8), new Uint8Array()]) {
    await writeFuseFile(fs, "/image.png", bytes);
    const args = ["-b", "--extension", "/image.png"];
    const result = await run(args, {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "???\n");
    assert.equal(evalSyncFile(undefined, args, () => bytes), "???\n");
  }
});

test("extension reuses one bounded read and releases its handle", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/blob.dat", png);
  let reads = 0, releases = 0;
  const fs = proxyFs(memory, {
    async read(...args: Parameters<typeof memory.read>) {
      assert.equal(++reads, 1);
      assert.equal(args[3], 33);
      return memory.read(...args);
    },
    async release(...args: Parameters<typeof memory.release>) {
      releases++;
      await memory.release(...args);
    },
  });
  const result = await run(["-b", "--extension", "/blob.dat"], {
    limits: { maxSniffBytes: 33, maxInputBytes: 33, maxChunkBytes: 33 },
  }, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "png\n");
  assert.equal(reads, 1);
  assert.equal(releases, 1);
});

test("extension preserves output formatting and MIME output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/blob.dat", png);
  for (const [args, expected] of [
    [["--extension", "/blob.dat"], "/blob.dat: png\n"],
    [["--extension", "-00", "/blob.dat"], "/blob.dat\0png\0"],
    [["-b", "--mime-type", "/blob.dat"], "image/png\n"],
    [["-bi", "/blob.dat"], "image/png; charset=binary\n"],
  ] as const) {
    const result = await run(args, {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

test("extension output is charged to the shared byte limit", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/blob.dat", png);
  for (const maxOutputBytes of [3, 4]) {
    const result = await run(["-b", "--extension", "/blob.dat"], { limits: { maxOutputBytes } }, { fs });
    assert.equal(result.exitCode, maxOutputBytes === 4 ? 0 : 1);
    assert.equal(result.stdout, maxOutputBytes === 4 ? "png\n" : "");
    assert.ok(result.stdoutBytes.length + result.stderrBytes.length <= maxOutputBytes);
  }
});

test("extension preserves cancellation during stdin cleanup", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel extension inspection");
  const stdin = (async function* () {
    try { yield png; }
    finally { controller.abort(reason); }
  })();
  await assert.rejects(run(["-b", "--extension", "-"], {}, { stdin, signal: controller.signal }), error => error === reason);
});
