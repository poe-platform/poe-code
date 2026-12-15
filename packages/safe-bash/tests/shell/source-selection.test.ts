import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ShellLimitError } from "../../src/shell/types.js";

test("source reuses each readable selection and opens fresh snapshots", async t => {
  const fs = createMemoryFuseFileSystem();
  const cwd = "/a/b/c/d";
  for (const path of ["/a", "/a/b", "/a/b/c", cwd]) await mkdirFusePath(fs, path);
  await writeFuseFile(fs, `${cwd}/run`, new TextEncoder().encode(":\n"));
  const counts: Record<string, number> = {};
  const counted = new Proxy(fs, { get(target, key, receiver) {
    const value = Reflect.get(target, key, receiver);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => {
      counts[String(key)] = (counts[String(key)] ?? 0) + 1;
      return Reflect.apply(value, target, args);
    };
  } });
  const shell = new Shell({ fs: counted, cwd, env: { PATH: `/a:/a/b:/a/b/c:${cwd}` } });
  try {
    const result = await shell.exec("for i in {1..100}; do source run; done");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    t.diagnostic(JSON.stringify(counts));
    assert.equal(counts.access, 100);
    assert.ok(counts.lookup! < 1000, `lookup calls: ${counts.lookup}`);
    assert.equal(counts.openSnapshot, 100);
    assert.equal(counts.release, 100);
    await writeFuseFile(fs, `${cwd}/run`, new TextEncoder().encode("return 7\n"));
    assert.equal((await shell.exec("source run")).exitCode, 7);
  } finally { await shell.dispose(); }
});

for (const failure of ["read", "openSnapshot", "access", "none"] as const) {
  test(`source releases retained selections after ${failure} failure`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/run", new TextEncoder().encode("return 7\n"));
    let retained = 0, opened = 0;
    const counted = new Proxy(fs, { get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        if (key === failure && (key !== "access" || args[1] === 4)) throw new Error(`injected ${failure} failure`);
        const result = await Reflect.apply(value, target, args);
        if (key === "lookup") retained++;
        if (key === "forget") retained -= args[1] as number;
        if (key === "openSnapshot") opened++;
        if (key === "release") opened--;
        return result;
      };
    } });
    const shell = new Shell({ fs: counted });
    try {
      const result = await shell.exec("source /run");
      assert.equal(result.exitCode, failure === "none" ? 7 : 1);
      assert.equal(opened, 0);
    } finally { await shell.dispose(); }
    assert.equal(retained, 0);
  });
}

test("source falls back when snapshots are unsupported", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/run", new TextEncoder().encode("return 7\n"));
  const shell = new Shell({ fs: new Proxy(fs, { get(target, key, receiver) {
    if (key === "openSnapshot") return undefined;
    const value = Reflect.get(target, key, receiver);
    return typeof value === "function" ? value.bind(target) : value;
  } }) });
  try { assert.equal((await shell.exec("source /run")).exitCode, 7); }
  finally { await shell.dispose(); }
});

test("source bounds a snapshot that grows after selection and releases it on cancellation", async () => {
  for (const abort of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/run", new TextEncoder().encode(":\n"));
    const controller = new AbortController();
    const reason = new Error("cancel source snapshot");
    let opened = 0;
    const wrapped = new Proxy(fs, { get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        if (key === "openSnapshot" && !abort) {
          await writeFuseFile(fs, "/run", new TextEncoder().encode(":\n".repeat(100)));
        }
        const result = await Reflect.apply(value, target, args);
        if (key === "openSnapshot") opened++;
        if (key === "release") opened--;
        if (key === "read" && abort) controller.abort(reason);
        return result;
      };
    } });
    const shell = new Shell({ fs: wrapped });
    try {
      await assert.rejects(shell.exec("source /run", { signal: controller.signal, limits: { maxSourceBytes: 64 } }),
        error => abort ? error === reason : error instanceof ShellLimitError && error.limit === "maxSourceBytes");
      assert.equal(opened, 0);
    } finally { await shell.dispose(); }
  }
});
