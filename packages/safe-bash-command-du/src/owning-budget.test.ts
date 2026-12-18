import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { FsError, type InvocationCleanup } from "safe-bash-contracts";
import { run, seed, trace, wrapped } from "./test-helpers.js";

for (const reason of [new FsError("EFBIG"), { exhausted: true }, undefined]) {
  test(`an exhausted owning budget rejects before filesystem work or output (${String(reason)})`, async () => {
    const base = createMemoryFuseFileSystem();
    await seed(base);
    const checked = trace(base);
    let checks = 0, writes = 0;
    try {
      await assert.rejects(run(["-bac", "tree"], {}, {
        fs: checked.fs,
        checkBudget() { if (++checks === 1) throw reason; },
        stdout: { async write() { writes++; } },
        stderr: { async write() { writes++; } },
      }), error => error === reason);
      assert.equal(checks, 1);
      assert.equal(checked.calls.length, 0);
      assert.equal(writes, 0);
    } finally { await base.destroy(); }
  });
}

test("every owning-budget checkpoint preserves its first failure and drains retained resources", async () => {
  const base = createMemoryFuseFileSystem();
  await seed(base);
  let checks = 0, stop = Infinity, lookups = 0, directories = 0, diagnostics = 0;
  let cleanup: InvocationCleanup | undefined;
  const reason = new FsError("ENOENT");
  const fs = wrapped(base, {
    async lookup(...args) { const entry = await base.lookup(...args); lookups++; return entry; },
    async forget(ino, count) { await base.forget(ino, count); lookups -= count; },
    async opendir(...args) { const handle = await base.opendir(...args); directories++; return handle; },
    async releasedir(...args) { await base.releasedir(...args); directories--; },
  });
  const context = {
    fs,
    checkBudget() { if (++checks === stop) throw reason; },
    registerCleanup(callback: InvocationCleanup) { cleanup = callback; },
    stderr: { async write() { diagnostics++; } },
  };
  try {
    const result = await run(["-bac", "--exclude=*missing[0-9]", "tree"], {}, context);
    assert.equal(result.exitCode, 0);
    assert.ok(result.stdout.includes("\ttotal\n"));
    const checkpoints = checks;
    assert.ok(checkpoints > 0, "the command must consult the owning budget");
    for (stop = 1; stop <= checkpoints; stop++) {
      checks = 0;
      await assert.rejects(run(["-bac", "--exclude=*missing[0-9]", "tree"], {}, context), error => error === reason);
      assert.equal(checks, stop, "error handling must not call the exhausted callback again");
      await cleanup!();
      await cleanup!();
      assert.equal(lookups, 0, `retained lookups after checkpoint ${stop}`);
      assert.equal(directories, 0, `open directories after checkpoint ${stop}`);
      assert.equal(diagnostics, 0);
    }
  } finally { await base.destroy(); }
});

test("owning-budget failure survives a failing filesystem cleanup", async () => {
  const base = createMemoryFuseFileSystem();
  await seed(base);
  const reason = new Error("owning budget exhausted");
  let opened = false, released = false;
  const fs = wrapped(base, {
    async opendir(...args) { const handle = await base.opendir(...args); opened = true; return handle; },
    async releasedir(...args) { await base.releasedir(...args); released = true; throw new Error("cleanup failed"); },
  });
  try {
    await assert.rejects(run(["-bac", "tree"], {}, { fs, checkBudget() { if (opened) throw reason; } }), error => error === reason);
    assert.equal(released, true);
  } finally { await base.destroy(); }
});

test("a permitting owning budget retains the local maxSteps limit", async () => {
  let checks = 0;
  const result = await run(["-bac", "tree"], { limits: { maxSteps: 5 } }, { checkBudget() { checks++; } });
  assert.ok(checks > 0);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /work limit exceeded/u);
});
