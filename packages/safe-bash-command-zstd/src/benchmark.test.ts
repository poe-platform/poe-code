import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

// zstd 1.5.7: -b3 -e4 -i0 -B1K succeeds, reports two levels to stderr,
// leaves stdout empty and does not create compressed files. Speeds are variable.
test("benchmark measures a level range without publishing or removing files", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from("benchmark data\n".repeat(100));
  await writeFuseFile(fs, "/input", input);
  await writeFuseFile(fs, "/output", Buffer.from("keep"));
  const result = await run("zstd", ["-b3e4i0", "-B1K", "--rm", "-f", "-o/output", "/input"], chunks(), { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("3#"), result.stderr);
  assert.ok(result.stderr.includes("4#"), result.stderr);
  assert.ok(result.stderr.includes("MB/s"), result.stderr);
  assert.ok(result.stderr.includes(String(input.length)), result.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "keep");
  await assert.rejects(readFuseFile(fs, "/input.zst"), { code: "ENOENT" });
});

test("benchmark combines files by default and separates them with -S", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/one", Buffer.from("a".repeat(100)));
  await writeFuseFile(fs, "/two", Buffer.from("b".repeat(200)));
  for (const separate of [false, true]) {
    const result = await run("zstd", ["-b1i0", ...(separate ? ["-S"] : []), "/one", "/two"], chunks(), { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr.trim().split("\n").length, separate ? 2 : 1);
    assert.ok(result.stderr.includes(separate ? "/one" : "300"));
    assert.ok(result.stderr.includes(separate ? "/two" : "2 files"));
  }
});

test("benchmark supports decompression and rejects missing inputs without output", async () => {
  const fs = createMemoryFuseFileSystem();
  const encoded = await run("zstd", ["-c"], chunks(Buffer.from("round trip")));
  await writeFuseFile(fs, "/input.zst", encoded.stdout);
  const result = await run("zstd", ["-b3i0", "-d", "/input.zst"], chunks(), { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("MB/s"));
  const missing = await run("zstd", ["-b3i0", "/missing"], chunks(), { fs });
  assert.notEqual(missing.exitCode, 0);
  assert.equal(missing.stdout.length, 0);
});

test("benchmark quiet mode, dictionary input, and block limit", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("dictionary input".repeat(5000)));
  await writeFuseFile(fs, "/dict", Buffer.from("dictionary input"));
  const quiet = await run("zstd", ["-b1i0qq", "-D/dict", "/input"], chunks(), { fs });
  assert.equal(quiet.exitCode, 0, quiet.stderr);
  assert.equal(quiet.stdout.length, 0);
  assert.equal(quiet.stderr, "");
  const limited = await run("zstd", ["-b1i0", "-B1", "/input"], chunks(), { fs });
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("65536 blocks"), limited.stderr);
});

test("benchmark cancellation interrupts timed repetitions", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("benchmark"));
  const controller = new AbortController();
  const reason = new Error("stop benchmark");
  const timer = setTimeout(() => controller.abort(reason), 10);
  try {
    await assert.rejects(run("zstd", ["-b1i3", "/input"], chunks(), { fs, signal: controller.signal }), reason);
  } finally { clearTimeout(timer); }
});

test("benchmark respects input and cumulative decoded-byte budgets", async () => {
  const { createZstdCommand } = await import("./index.js");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("benchmark"));
  const failure = new Error("benchmark input budget exceeded");
  await assert.rejects(run("zstd", ["-b1i0", "/input"], chunks(), {
    fs, inputBudget: { maxBytes: 1, check(total) { if (total > 1) throw failure; } },
  }), error => error === failure);
  let stderr = "";
  const result = await createZstdCommand({ maxDecodedBytes: 9 }).execute({
    command: "zstd", args: ["-b1e2i0", "/input"], cwd: "/", env: {}, fs,
    stdin: chunks(), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("benchmark must not write stdout"); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  assert.equal(result.exitCode, 1, stderr);
  assert.ok(stderr.includes("decoded byte limit exceeded"), stderr);
  assert.ok(stderr.includes("1#"), stderr);
  assert.equal(stderr.includes("2#"), false, stderr);
});
