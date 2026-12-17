import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { collect } from "safe-bash-io-engine/internal";
import { decodedInput } from "./decoded-input.js";

// GNU zmore(1): missing names are tried with .gz, .z, then .Z appended.
const suffixes = [".gz", ".z", ".Z"];
for (const available of [["", ...suffixes], suffixes, [".z", ".Z"], [".Z"]]) {
  test(`decoded input selects the first existing name from ${available}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const suffix of available) await writeFuseFile(fs, `/log${suffix}`, gzipSync(`selected ${suffix}\n`));
    const context: CommandContext = {
      command: "zmore", args: [], fs, cwd: "/", env: {}, stdin: toByteSource("stdin\n"),
      signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} },
    };
    const decode = decodedInput(context, {}, undefined, suffixes);
    assert.equal(new TextDecoder().decode(await collect(decode("log"), context.signal)), `selected ${available[0]}\n`);
    assert.equal(new TextDecoder().decode(await collect(decode("-"), context.signal)), "stdin\n");
    for (const suffix of available) {
      assert.deepEqual(await readFuseFile(fs, `/log${suffix}`), new Uint8Array(gzipSync(`selected ${suffix}\n`)));
    }
    if (!available.includes("")) await assert.rejects(resolveFusePath(fs, "/log"), { code: "ENOENT" });
  });
}

test("suffix lookup preserves missing errors, cancellation, access errors and the shared byte budget", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a.gz", gzipSync("hi\n"));
  await writeFuseFile(fs, "/b.Z", gzipSync("bye\n"));
  const controller = new AbortController();
  const context: CommandContext = {
    command: "zmore", args: [], fs, cwd: "/", env: {}, stdin: toByteSource(""),
    signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} },
  };
  const decode = decodedInput(context, { maxDecodedBytes: 6 }, undefined, suffixes);
  await assert.rejects(collect(decode("missing"), context.signal), { code: "ENOENT", path: "/missing" });
  assert.equal(new TextDecoder().decode(await collect(decode("a"), context.signal)), "hi\n");
  await assert.rejects(collect(decode("b"), context.signal), /decompression decoded byte limit exceeded/);
  await assert.rejects(collect(decodedInput(context, {})("a"), context.signal), { code: "ENOENT" });
  const denied = new FsError("EACCES");
  let lookups = 0;
  const restricted = { ...context, fs: { ...fs, async lookup() { lookups++; throw denied; } } };
  await assert.rejects(collect(decodedInput(restricted, {}, undefined, suffixes)("a"), context.signal), { code: "EACCES" });
  assert.equal(lookups, 1);
  const reason = new Error("cancel suffix lookup");
  controller.abort(reason);
  await assert.rejects(collect(decode("a"), context.signal), error => error === reason);
});
