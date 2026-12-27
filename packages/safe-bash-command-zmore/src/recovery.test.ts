import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readBytes, toByteSource } from "safe-bash-contracts";
import { createZmoreCommand } from "./index.js";

// Recorded GNU zmore (gzip 1.12): gzip's output and diagnostics share the
// pager's input. Its successful status survives bad files and missing operands.
for (const damage of ["crc", "truncated", "missing", "none"] as const) {
  for (const [more, pager] of [["", "more"], ["-s", "more"], ["", "cat"]] as const) test(`zmore pages ${damage} input and continues with MORE=${more} PAGER=${pager}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = gzipSync("prefix\n");
    const compressed = damage === "truncated" ? original.subarray(0, -4) : original.slice();
    if (damage === "crc") compressed[compressed.length - 8]! ^= 1;
    const later = gzipSync("later\n");
    let stdout = "", stderr = "", calls = 0;
    try {
      if (damage !== "missing") await writeFuseFile(fs, "/first.gz", compressed);
      await writeFuseFile(fs, "/good.gz", later);
      const result = await createZmoreCommand().execute({
        command: "zmore", args: ["first.gz", "good.gz"], fs, cwd: "/", env: { MORE: more, PAGER: pager },
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        async invoke(_command, _args, options) {
          calls++;
          assert.equal(stdout, "");
          for await (const bytes of readBytes(options!.stdin!)) await options!.stdout!.write(bytes);
          return { exitCode: 7 };
        },
      });
      const diagnostic = damage === "crc" ? "\ngzip: first.gz: invalid compressed data--crc error\n"
        : damage === "truncated" ? "\ngzip: first.gz: unexpected end of file\n"
        : damage === "missing" ? "gzip: first.gz: No such file or directory\n" : "";
      assert.equal(stdout, "::::::::::::::\nfirst.gz\n::::::::::::::\n" +
        (damage === "missing" ? "" : "prefix\n") + diagnostic +
        "::::::::::::::\ngood.gz\n::::::::::::::\nlater\n");
      assert.equal(stderr, "");
      assert.equal(result.exitCode, pager === "cat" ? 7 : 0);
      assert.equal(calls, pager === "cat" ? 1 : 0);
      if (damage !== "missing") assert.deepEqual(await readFuseFile(fs, "/first.gz"), new Uint8Array(compressed));
      assert.deepEqual(await readFuseFile(fs, "/good.gz"), new Uint8Array(later));
    } finally { await fs.destroy(); }
  });
}

test("zmore keeps one decoded budget across corrupt and later files", async () => {
  const fs = createMemoryFuseFileSystem();
  const damaged = gzipSync("prefix\n");
  damaged[damaged.length - 8]! ^= 1;
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/bad.gz", damaged);
    await writeFuseFile(fs, "/later", new TextEncoder().encode("later\n"));
    const result = await createZmoreCommand({ maxDecodedBytes: 8 }).execute({
      command: "zmore", args: ["bad.gz", "later"], fs, cwd: "/", env: {},
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(stdout, "::::::::::::::\nbad.gz\n::::::::::::::\nprefix\n\ngzip: bad.gz: invalid compressed data--crc error\n");
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /decompression decoded byte limit exceeded/);
  } finally { await fs.destroy(); }
});

for (const pager of ["more", "cat"]) test(`zmore preserves cancellation during decoded output and closes the input with PAGER=${pager}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("stop paging");
  let closed = false;
  try {
    await assert.rejects(async () => createZmoreCommand().execute({
      command: "zmore", args: [], fs, cwd: "/", env: { PAGER: pager }, signal: controller.signal,
      stdin: (async function* () {
        try { yield gzipSync("prefix\n"); assert.fail("Read after cancellation"); }
        finally { closed = true; }
      })(),
      stdout: { async write() { controller.abort(reason); } },
      stderr: { async write() { assert.fail("Cancellation became a diagnostic"); } },
      async invoke(_command, _args, options) {
        for await (const bytes of readBytes(options!.stdin!, options!.signal)) await options!.stdout!.write(bytes);
        return { exitCode: 0 };
      },
    }), error => error === reason);
    assert.equal(closed, true);
  } finally { await fs.destroy(); }
});
