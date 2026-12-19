import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { evalSyncFile } from "./index.js";
import { proxyFs, run } from "./helpers.js";

const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

test("--apple reports the GIF creator/type from content with the existing bounded read", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/blob.bin", gif);
  let reads = 0, releases = 0;
  let signal: AbortSignal | undefined;
  const fs = proxyFs(memory, {
    async read(...args: Parameters<typeof memory.read>) {
      reads++;
      assert.equal(args[3], 33);
      signal = args[4]?.signal;
      return memory.read(...args);
    },
    async release(...args: Parameters<typeof memory.release>) {
      releases++;
      return memory.release(...args);
    },
  });
  const result = await run(["-b", "--apple", "/blob.bin"], {
    limits: { maxSniffBytes: 33, maxInputBytes: 33 },
  }, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "8BIMGIFf\n");
  assert.equal(result.stderr, "");
  assert.equal(reads, 1);
  assert.equal(releases, 1);
  assert.equal(signal?.aborted, true);
});

test("Apple output supports stdin and the synchronous evaluator without changing MIME or descriptions", async () => {
  for (const [flags, expected] of [
    [["--apple"], "8BIMGIFf\n"],
    [["--apple", "--mime-type"], "8BIMGIFf\n"],
    [["--apple", "--mime"], "8BIMGIFf; charset=binary\n"],
    [["--mime-type"], "image/gif\n"],
    [["--mime"], "image/gif; charset=binary\n"],
    [[], "GIF image data, version 89a, 1 x 1\n"],
  ] as const) {
    const args = ["-b", ...flags, "-"];
    const result = await run(args, {}, { stdin: toByteSource(gif) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(evalSyncFile(gif, args), expected);
  }
});

test("Apple output respects inspection caps and excluded magic instead of guessing from a GIF name", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/blob.bin", gif);
  await writeFuseFile(fs, "/fake.gif", Buffer.from("hello\n"));
  for (const args of [
    ["--apple", "/fake.gif"],
    ["--apple", "-e", "soft", "/blob.bin"],
    ["--apple", "-P", "bytes=8", "/blob.bin"],
  ]) {
    const result = await run(["-b", ...args], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "UNKNUNKN\n");
  }
  const limited = await run(["-b", "--apple", "/blob.bin"], { limits: { maxOutputBytes: 8 } }, { fs });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderrBytes.length <= 8);
});
