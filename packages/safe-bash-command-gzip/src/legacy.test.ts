import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createGzipCommand } from "./index.js";
import { chunks, run } from "./test-helpers.js";

// GNU gzip 1.14 -dc: exit 0, stdout ABBA, empty stderr for both fixtures.
for (const [format, hex] of [
  ["pack", "1f1e00000004020100414285"],
  ["LZH", "1fa0000420042430b700600000"],
] as const) {
  const bytes = Buffer.from(hex, "hex");
  test(`${format} supports gzip test/stdout, gunzip files and zcat`, async () => {
    for (const args of [["-dc"], ["-fdc"], ["-t"]]) {
      const result = await run("gzip", args, chunks(...Array.from(bytes, byte => Uint8Array.of(byte))));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout.toString(), args[0] === "-t" ? "" : "ABBA");
    }
    const cat = await run("zcat", [], chunks(bytes));
    assert.equal(cat.exitCode, 0, cat.stderr);
    assert.equal(cat.stdout.toString(), "ABBA");
    await writeFuseFile(cat.fs, "/input.z", bytes);
    const file = await run("gunzip", ["/input.z"], chunks(), { fs: cat.fs });
    assert.equal(file.exitCode, 0, file.stderr);
    assert.equal(Buffer.from(await readFuseFile(file.fs, "/input")).toString(), "ABBA");
    await assert.rejects(readFuseFile(file.fs, "/input.z"), { code: "ENOENT" });
  });

  test(`${format} respects output limits and retains a failed file operand`, async () => {
    const fs = (await run("gzip")).fs;
    await writeFuseFile(fs, "/input.z", bytes);
    let stdout = "", stderr = "";
    const result = await createGzipCommand({ maxDecodedBytes: 3 }).execute({
      command: "gzip", args: ["-d", "/input.z"], stdin: chunks(), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /decoded byte limit/u);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.z")), bytes);
    await assert.rejects(readFuseFile(fs, "/input"), { code: "ENOENT" });
  });
}

test("LZH stops at the decoded byte budget across dictionary windows", async () => {
  // GNU gzip 1.14 decodes 10241 A bytes from these overlapping matches.
  const bytes = Buffer.from("1fa00001000004100002800001fd000000", "hex");
  let written = 0, stderr = "", closed = false;
  const source = (async function* () { try { yield bytes; } finally { closed = true; } })();
  const result = await createGzipCommand({ maxDecodedBytes: 8192 }).execute({
    command: "gzip", args: ["-dc"], stdin: source, cwd: "/", env: {}, fs: (await run("gzip")).fs,
    signal: new AbortController().signal,
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(written, 8192);
  assert.equal(closed, true);
  assert.match(stderr, /decoded byte limit/u);
});
