import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { FsError, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { parseOptions } from "./options.js";

function context(fs: FuseFileSystem, signal = new AbortController().signal): CommandContext {
  return { command: "gzip", args: [], cwd: "/", env: {}, fs, signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } };
}

test("recursive planning retains siblings and releases entries after a child error", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/dir");
  for (const name of ["before", "conflict", "after", "conflict.gz"]) {
    await writeFuseFile(memory, `/dir/${name}`, new Uint8Array());
  }
  let lookups = 0, forgets = 0;
  const command = context({ ...memory,
    async lookup(...args) { const entry = await memory.lookup(...args); lookups++; return entry; },
    async forget(ino, count) { forgets += count; return memory.forget(ino, count); },
    async destroy() { assert.fail("borrowed filesystem destroyed"); },
  });
  const errors: unknown[] = [];
  const plans = await planOperands(command, parseOptions("gzip", ["-kr", "/dir"]), async error => { errors.push(error); });
  try {
    assert.deepEqual(plans.map(plan => plan.source).sort(), ["/dir/after", "/dir/before"]);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof FsError);
    assert.equal(errors[0].code, "EEXIST");
  } finally { await Promise.all(plans.map(plan => plan.release())); }
  assert.equal(lookups, forgets);
});

test("recoverable planning preserves fail-fast callers and rejects overlapping destinations", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", new Uint8Array());
  const command = context(memory);
  await assert.rejects(planOperands(command, parseOptions("gzip", ["missing", "input"])), { code: "ENOENT" });
  await assert.rejects(planOperands(command, parseOptions("gzip", ["-k", "input", "input"]), async () => {
    assert.fail("overlap must not be recovered");
  }), { code: "EINVAL" });
});

for (const failure of ["readonly", "abort"] as const) {
  test(`recursive recovery does not suppress ${failure}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/dir");
    await writeFuseFile(memory, "/dir/input", new Uint8Array());
    const controller = new AbortController();
    const error = new FsError(failure === "readonly" ? "EROFS" : "EACCES");
    const command = context({ ...memory, async lookup(...args) {
      if (new TextDecoder().decode(args[1]) === "input") {
        if (failure === "abort") controller.abort(error);
        throw error;
      }
      return memory.lookup(...args);
    } }, controller.signal);
    await assert.rejects(planOperands(command, parseOptions("gzip", ["-r", "/dir"]), async () => {
      assert.fail("fatal error must not be recovered");
    }), { code: error.code });
  });
}
