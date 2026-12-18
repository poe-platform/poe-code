import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { standardCommands } from "../../src/commands/index.js";
import { FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

for (const snapshots of ["supported", "absent", "unsupported"] as const) {
  test(`bash resolves script operands once per launch, snapshots=${snapshots}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/a/b/c", { recursive: true });
    await writeFuseFile(fs, "/a/b/c/run", new TextEncoder().encode("exit 7\n"));
    await symlinkFusePath(fs, "run", "/a/b/c/link");
    let lookups = 0, retained = 0, opened = 0;
    const counted = new Proxy(fs, { get(target, key, receiver) {
      if (key === "openSnapshot" && snapshots === "absent") return undefined;
      if (key === "openSnapshot" && snapshots === "unsupported") return async () => { throw new FsError("ENOTSUP"); };
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const result = await Reflect.apply(value, target, args);
        if (key === "lookup") { lookups++; retained++; }
        if (key === "forget") retained -= args[1] as number;
        if (key === "openSnapshot" || key === "open") opened++;
        if (key === "release") opened--;
        return result;
      };
    } });
    const shell = new Shell({ fs: counted, cwd: "/" }).use(standardCommands());
    t.after(() => shell.dispose());
    for (const [operand, count] of [["/a/b/c/run", 4], ["/a/b/c/link", 5]] as const) {
      for (const status of [7, 9]) {
        await writeFuseFile(fs, "/a/b/c/run", new TextEncoder().encode(`exit ${status}\n`));
        lookups = 0;
        const result = await shell.exec(`bash ${operand}`);
        assert.equal(result.exitCode, status, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(lookups, count);
        assert.equal(opened, 0);
      }
    }
    await shell.dispose();
    assert.equal(retained, 0);
  });
}

for (const failure of ["access", "openSnapshot", "read", "limit", "growth", "abort", "none"] as const) {
  test(`bash releases its script selection after ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/run", new TextEncoder().encode("exit 7\n"));
    const controller = new AbortController();
    const reason = new Error("cancel script read");
    let retained = 0, opened = 0;
    const counted = new Proxy(fs, { get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        if (key === failure && (key !== "access" || args[1] === 4)) throw new FsError("EACCES");
        if (key === "openSnapshot" && failure === "growth") {
          await writeFuseFile(fs, "/run", new TextEncoder().encode(":\n".repeat(100)));
        }
        const result = await Reflect.apply(value, target, args);
        if (key === "lookup") retained++;
        if (key === "forget") retained -= args[1] as number;
        if (key === "openSnapshot" || key === "open") opened++;
        if (key === "release") opened--;
        if (key === "read" && failure === "abort") controller.abort(reason);
        return result;
      };
    } });
    const shell = new Shell({ fs: counted }).use(standardCommands());
    try {
      const run = shell.exec("bash /run", { signal: controller.signal, limits: { maxSourceBytes: failure === "limit" ? 10 : 64 } });
      if (failure === "limit" || failure === "growth" || failure === "abort") {
        await assert.rejects(run, error => failure === "abort" ? error === reason : error instanceof ShellLimitError && error.limit === "maxSourceBytes");
      } else {
        const result = await run;
        assert.equal(result.exitCode, failure === "none" ? 7 : 126);
        if (failure !== "none") assert.match(result.stderr, /Permission denied/);
      }
    } finally { await shell.dispose(); }
    assert.equal(opened, 0);
    assert.equal(retained, 0);
  });
}

test("bash releases rejected PATH candidates and reads the selected entry once", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/denied");
  await mkdirFusePath(fs, "/directory/run", { recursive: true });
  await mkdirFusePath(fs, "/allowed");
  await writeFuseFile(fs, "/denied/run", new TextEncoder().encode("exit 1\n"));
  await writeFuseFile(fs, "/allowed/run", new TextEncoder().encode("exit 7\n"));
  let retained = 0, lookups = 0, accesses = 0;
  const counted = new Proxy(fs, { get(target, key, receiver) {
    const value = Reflect.get(target, key, receiver);
    if (typeof value !== "function") return value;
    return async (...args: unknown[]) => {
      if (key === "access" && args[1] === 4) {
        accesses++;
        if (accesses === 1) throw new FsError("EACCES");
      }
      const result = await Reflect.apply(value, target, args);
      if (key === "lookup") {
        lookups++; retained++;
      }
      if (key === "forget") retained -= args[1] as number;
      return result;
    };
  } });
  const shell = new Shell({ fs: counted }).use(standardCommands());
  try {
    const result = await shell.exec("PATH=/denied:/directory:/allowed bash run");
    assert.equal(result.exitCode, 7, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(accesses, 2);
    assert.equal(lookups, 6);
  } finally { await shell.dispose(); }
  assert.equal(retained, 0);
});
