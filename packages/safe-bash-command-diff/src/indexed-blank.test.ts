import { storageBudget } from "./storage.test-support.js";
import { writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileHandle } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { Budget } from "safe-bash-diff-engine/shared";
import { filesystem, run } from "./helpers.test-support.js";

for (const format of [[], ["-u"], ["-c"], ["-e"], ["-n"], ["-D", "FLAG"], ["-y"], ["-y", "--suppress-common-lines"], ["-q"]]) {
  test(`indexed blank filtering preserves buffered output: ${format}`, async () => {
    let random = 1786;
    const pick = () => (random = Math.imul(random, 1664525) + 1013904223 >>> 0);
    const lines = ["\n", " \t\r\n", "same\n", "left\n", "right\n", ".\n", "é\n"];
    for (let sample = 0; sample < 40; sample++) {
      const text = () => Array.from({ length: pick() % 20 }, () => lines[pick() % lines.length]!).join("");
      const files = { left: text(), right: text() };
      const args = ["-B", ...(sample % 2 ? ["-b"] : []), ...format, "left", "right"];
      const indexed = await run("diff", args, { files });
      const buffered = await run("diff", ["-I", "^__unused_ignore_pattern__$", ...args], { files, buffered: true });
      assert.deepEqual([indexed.exitCode, indexed.stdout, indexed.stderr], [buffered.exitCode, buffered.stdout, buffered.stderr], JSON.stringify({ args, files }));
    }
  });
}

for (const failure of ["none", "cancel", "storage"] as const) test(`blank filtering scans generated long lines through caller storage: ${failure}`, async t => {
  storageBudget(t, 2);
  const fs = await filesystem();
  const controller = new AbortController(), reason = new Error("blank scan stopped");
  const block = new Uint8Array(16384).fill(32);
  const common = Array.from({ length: 8 }, (_, index) => `same${index}\n`).join("");
  await writeFuseFile(fs, "/work/left", { async *[Symbol.asyncIterator]() {
    for (let index = 0; index < 40; index++) yield block;
    yield new TextEncoder().encode(`\n${common}old\n`);
  } });
  await writeFuseFile(fs, "/work/right", new TextEncoder().encode(`${common}new\n`));
  t.mock.method(Budget.prototype, "read", async () => assert.fail("whole-file collector"));
  t.mock.method(Budget.prototype, "readDiff", async () => assert.fail("whole-file collector"));
  let opened = 0, closed = 0;
  const core = fs;
  const anonymous = new Set<FuseFileHandle>();
  const create = core.createAnonymous!, write = core.write!, release = core.release;
  core.createAnonymous = async (...args: Parameters<typeof create>) => {
    const entry = await create(...args); opened++; anonymous.add(entry.fh); return entry;
  };
  core.write = async (...args: Parameters<typeof write>) => {
    assert.ok(args[3].length <= 16384);
    if (failure === "storage") throw reason;
    if (failure === "cancel") controller.abort(reason);
    return write(...args);
  };
  t.mock.method(core, "release", async (...args: Parameters<typeof release>) => {
    if (anonymous.delete(args[1])) closed++;
    return release(...args);
  });
  let stdout = "";
  const result = run("diff", ["-B", "-b", "-u", "-L", "left", "-L", "right", "left", "right"], { fs: fs, signal: controller.signal,
    stdout: { async write(bytes) { assert.ok(bytes.length <= 16384); await Promise.resolve(); stdout += new TextDecoder().decode(bytes); } },
  });
  if (failure === "cancel") { await assert.rejects(result, error => error === reason); assert.equal(stdout, ""); }
  else if (failure === "storage") {
    const output = await result;
    assert.equal(output.exitCode, 2);
    assert.equal(output.stderr, "diff: internal error\n");
    assert.equal(stdout, "");
  }
  else { assert.equal((await result).exitCode, 1); assert.equal(stdout, "--- left\n+++ right\n@@ -7,4 +6,4 @@\n same5\n same6\n same7\n-old\n+new\n"); }
  assert.ok(opened > 0); assert.equal(closed, opened);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["left", "right"]);
});
