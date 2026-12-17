import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZlessCommand } from "./index.js";

for (const maxDecodedBytes of [100, 2]) test(`zless reads gzip files with a ${maxDecodedBytes} byte budget`, async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("hi\n");
  await writeFuseFile(fs, "/a.gz", compressed);
  await writeFuseFile(fs, "/a", new TextEncoder().encode("hi\n"));
  const args = createCommandArguments(["a.gz"]);
  let stdout = "", stderr = "";
  const result = await createZlessCommand({ maxDecodedBytes }).execute({
    command: "zless", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  if (maxDecodedBytes === 100) {
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "hi\n");
    assert.equal(stderr, "");
  } else {
    assert.equal(result.exitCode, 1, stderr);
    assert.match(stderr, /decompression decoded byte limit exceeded/);
  }
  assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(compressed));
});

// Recorded GNU gzip 1.12 / less: a damaged trailer reports a gzip diagnostic,
// retains decoded text, continues with later operands, and keeps the pager status.
for (const damage of ["crc", "truncated", "none"] as const) {
  for (const flags of [[], ["-N"]]) test(`zless retains ${damage} input before later operands with ${flags}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = gzipSync("prefix\n");
    const compressed = damage === "truncated" ? original.subarray(0, -4) : original.slice();
    if (damage === "crc") compressed[compressed.length - 8]! ^= 1;
    const later = gzipSync("later\n");
    try {
      await writeFuseFile(fs, "/bad.gz", compressed);
      await writeFuseFile(fs, "/good.gz", later);
      const args = createCommandArguments([...flags, "bad.gz", "good.gz"]);
      let stdout = "", stderr = "";
      const result = await createZlessCommand().execute({
        command: "zless", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(stdout, flags.length ? "     1  prefix\n     1  later\n" : "prefix\nlater\n");
      assert.equal(result.exitCode, 0, stderr);
      if (damage === "none") assert.equal(stderr, "");
      else assert.match(stderr, damage === "crc" ? /gzip: bad.gz: incorrect data check/ : /gzip: bad.gz: unexpected end of file/);
      assert.deepEqual(await readFuseFile(fs, "/bad.gz"), new Uint8Array(compressed));
      assert.deepEqual(await readFuseFile(fs, "/good.gz"), new Uint8Array(later));
    } finally { await fs.destroy(); }
  });
}

test("zless keeps one decoded budget across a damaged file and later inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  const damaged = gzipSync("prefix\n");
  damaged[damaged.length - 8]! ^= 1;
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/bad.gz", damaged);
    await writeFuseFile(fs, "/later", new TextEncoder().encode("later\n"));
    const result = await createZlessCommand({ maxDecodedBytes: 8 }).execute({
      command: "zless", args: ["bad.gz", "later"], fs, cwd: "/", env: {},
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(stdout, "prefix\n");
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /incorrect data check/);
    assert.match(stderr, /decompression decoded byte limit exceeded/);
  } finally { await fs.destroy(); }
});

test("zless preserves cancellation during decoded output and closes the input", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("stop paging");
  let closed = false;
  try {
    await assert.rejects(async () => createZlessCommand().execute({
      command: "zless", args: [], fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {
        try { yield gzipSync("prefix\n"); assert.fail("Read after cancellation"); }
        finally { closed = true; }
      })(),
      stdout: { async write() { controller.abort(reason); } },
      stderr: { async write() { assert.fail("Cancellation became a diagnostic"); } },
    }), error => error === reason);
    assert.equal(closed, true);
  } finally { await fs.destroy(); }
});
