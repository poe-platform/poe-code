import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("first-entry CDPATH hits create promises per checkpoint, not per character", async context => {
  const counts: number[] = [];
  const lookupCounts: number[] = [];
  for (const unused of [0, 128, 1024]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    const cdpath = ["/", ...Array.from({ length: unused }, (_, index) => `/workspace/project${index}`)].join(":");
    let lookups = 0;
    const shell = new Shell({ fs: {
      ...fs,
      lookup(...args) { lookups++; return fs.lookup(...args); },
    }, env: { CDPATH: cdpath } });
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    try {
      hook.enable();
      const result = await shell.exec("for i in {1..4}; do cd work || exit 1; done");
      hook.disable();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "/work\n".repeat(4));
      assert.equal(result.stderr, "");
      counts.push(promises);
      lookupCounts.push(lookups);
      assert.ok(promises - counts[0]! < 32 * 4 * Math.ceil(cdpath.length / 128) + 512,
        `per-character promises: ${counts.join(", ")}`);
    } finally { hook.disable(); await shell.dispose(); }
  }
  context.diagnostic(`promise counts: ${counts.join(", ")}; lookups: ${lookupCounts.join(", ")}`);
  assert.deepEqual(lookupCounts, [lookupCounts[0], lookupCounts[0], lookupCounts[0]]);
});

test("CDPATH validates unused Unicode components and charges every command", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  // With the target and cwd charges, the emoji straddles a work checkpoint.
  const shell = new Shell({ fs, env: { CDPATH: `/:${"a".repeat(120)}🙂é` } });
  context.after(() => shell.dispose());
  for (const [limits, diagnostic] of [
    [{ maxCdPathBytes: 128, maxCdPathComponents: 2, maxCdWork: 1000 }, ""],
    [{ maxCdPathBytes: 127 }, "CDPATH byte limit exceeded"],
    [{ maxCdPathComponents: 1 }, "CDPATH component limit exceeded"],
    [{ maxCdWork: 132 }, "helper work limit exceeded"],
    [{ maxCdPathBytes: 127, maxCdWork: 120 }, "helper work limit exceeded"],
  ] as const) {
    const result = await shell.exec("cd work; cd work", { limits });
    assert.equal(result.exitCode, diagnostic ? 1 : 0);
    assert.equal(result.stdout, diagnostic ? "" : "/work\n/work\n");
    assert.equal(result.stderr, diagnostic ? `shell: line 1: cd: ${diagnostic}\n`.repeat(2) : "");
  }
});

test("CDPATH changes take effect on the next command", async context => {
  const fs = createMemoryFuseFileSystem();
  for (const root of ["/first", "/second"]) await mkdirFusePath(fs, `${root}/work`, { recursive: true });
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  const result = await shell.exec("CDPATH=/first:/second; cd work; CDPATH=/second:/first; cd work; CDPATH=/first; cd work");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/first/work\n/second/work\n/first/work\n");
  assert.equal(result.stderr, "");
});

test("CDPATH scanning yields for cancellation before probing the first hit", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  let lookups = 0;
  const shell = new Shell({ fs: {
    ...fs,
    lookup(...args) { lookups++; return fs.lookup(...args); },
  }, env: { CDPATH: `/:${"a".repeat(32_768)}` } });
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "CDPATH scan" });
  let timer: NodeJS.Immediate | undefined;
  let beforeScan = 0;
  shell.use((command, next) => {
    if (command.command === "cd") {
      beforeScan = lookups;
      timer = setImmediate(() => controller.abort(reason));
    }
    return next();
  });
  try {
    await assert.rejects(shell.exec("cd work", { signal: controller.signal }), error => error === reason);
    assert.equal(lookups, beforeScan);
  } finally { clearImmediate(timer); }
});
