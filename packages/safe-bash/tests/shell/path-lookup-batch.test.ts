import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, renameFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { PathLookup, PathLookupBatch } from "../../src/shell/path-lookup.js";

for (const depth of [1, 10, 20]) {
  for (const present of [true, false]) {
    test(`discovery shares ${depth} ancestors for 100 distinct ${present ? "hits" : "misses"}`, async context => {
      const fs = createMemoryFuseFileSystem();
      const directory = "/tools".repeat(depth);
      await mkdirFusePath(fs, directory, { recursive: true });
      const names = Array.from({ length: 100 }, (_, index) => `job${99 - index}`);
      if (present) for (const name of names) {
        await writeFuseFile(fs, `${directory}/${name}`, new TextEncoder().encode(":"), { mode: 0o755 });
      }
      const lookup = context.mock.method(fs, "lookup");
      const forget = context.mock.method(fs, "forget");
      const access = context.mock.method(fs, "access");
      const shell = new Shell({ fs, commands: new CommandRegistry(), cwd: "/", env: { PATH: directory } });
      context.after(() => shell.dispose());
      const result = await shell.exec(`command -v ${names.join(" ")}`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, present ? 0 : 1);
      assert.equal(result.stdout, present ? names.map(name => `${directory}/${name}\n`).join("") : "");
      assert.ok(lookup.mock.callCount() <= depth + names.length, `${lookup.mock.callCount()} lookups for depth ${depth}`);
      assert.equal(access.mock.calls.filter(call => call.arguments[1] === 1 && call.arguments[0] !== fs.root).length, present ? names.length : 0);
      const acquired = new Map<unknown, number>();
      for (const call of lookup.mock.calls) {
        try {
          const { ino } = (await call.result)!;
          acquired.set(ino, (acquired.get(ino) ?? 0) + 1);
        } catch { /* Missing names own no references. */ }
      }
      for (const call of forget.mock.calls) {
        const [ino, count] = call.arguments;
        acquired.set(ino, (acquired.get(ino) ?? 0) - count);
      }
      assert.ok([...acquired.values()].every(count => count === 0), "all lookup references are released before exec returns");
    });
  }
}

test("batch discovery reuses missing children through directories, symlinks and ENOTDIR", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tools");
  await symlinkFusePath(fs, "/tools", "/alias");
  await writeFuseFile(fs, "/file", new Uint8Array());
  const lookup = context.mock.method(fs, "lookup");
  const shell = new Shell({ fs, env: { PATH: "/tools:/alias:/file" } });
  context.after(() => shell.dispose());
  const probe = "command -v missing other";
  const first = await shell.exec(probe);
  const cold = lookup.mock.callCount();
  const repeated = await shell.exec(`${probe}; ${probe}`);
  assert.equal(first.exitCode, 1);
  assert.equal(repeated.exitCode, 1);
  assert.equal(repeated.stdout, "");
  assert.equal(repeated.stderr, "");
  assert.ok(cold > 0);
  assert.equal(lookup.mock.callCount() - cold, cold, "the second batch needs no backend lookups");
});

test("batch discovery preserves PATH order, permission checks and symlink resolution", async context => {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["/first", "/second"]) await mkdirFusePath(fs, directory);
  const script = new TextEncoder().encode(":");
  await writeFuseFile(fs, "/first/tool", script, { mode: 0o644 });
  await writeFuseFile(fs, "/second/tool", script, { mode: 0o755 });
  await writeFuseFile(fs, "/second/other", script, { mode: 0o755 });
  await symlinkFusePath(fs, "../second/other", "/first/relative");
  await symlinkFusePath(fs, "/second/tool", "/first/absolute");
  await symlinkFusePath(fs, "/second", "/alias");
  const shell = new Shell({ fs, commands: new CommandRegistry(), env: { PATH: "/first:/alias" } });
  context.after(() => shell.dispose());
  const result = await shell.exec("type -ap tool relative absolute other");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/alias/tool\n/first/relative\n/first/absolute\n/alias/other\n");
  let probes = 0;
  const access = fs.access.bind(fs);
  context.mock.method(fs, "access", async (...[ino, mask, options]: Parameters<typeof fs.access>) => {
    if (mask === 1 && ino !== fs.root && ++probes === 2) throw new FsError("EACCES");
    return access(ino, mask, options);
  });
  assert.equal((await shell.exec("type -ap tool tool", { env: { PATH: "/second" } })).stdout, "/second/tool\n");
  assert.equal(probes, 2, "each leaf receives its own executable access check");
});

for (const suspended of [false, true]) {
  test(`batch directory references observe ${suspended ? "opaque" : "synchronous"} mutation`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tools");
    await writeFuseFile(fs, "/tools/job", new Uint8Array(), { mode: 0o755 });
    const lookup = new PathLookup();
    const batch = new PathLookupBatch(lookup, fs, new AbortController().signal);
    try {
      const first = await batch.resolve("/tools/job");
      assert.ok(first);
      await first.forget();
      const resume = suspended ? lookup.suspend() : undefined;
      await renameFusePath(fs, "/tools", "/old");
      await mkdirFusePath(fs, "/tools");
      await writeFuseFile(fs, "/tools/job", new Uint8Array(), { mode: 0o755 });
      if (!suspended) lookup.invalidateSync();
      const second = await batch.resolve("/tools/job");
      assert.ok(second);
      await second.forget();
      assert.notEqual(second.ino, first.ino);
      resume?.();
    } finally { await batch.close(); }
  });
}

test("batch discovery admits complete pathnames before reusing directories", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/nested/tools", { recursive: true });
  await writeFuseFile(fs, "/nested/tools/job", new Uint8Array(), { mode: 0o755 });
  const lookup = context.mock.method(fs, "lookup");
  const shell = new Shell({ fs, commands: new CommandRegistry(), env: { PATH: "/nested/tools" } });
  context.after(() => shell.dispose());
  const result = await shell.exec("command -v job other", { limits: { maxPathnameComponents: 2 } });
  assert.equal(result.exitCode, 126);
  assert.match(result.stderr, /name too long/i);
  assert.equal(lookup.mock.callCount(), 0);
});

for (const failure of ["cancel", "quota", "output"] as const) {
  test(`batch directory references are released on ${failure} failure`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tools");
    await writeFuseFile(fs, "/tools/job", new Uint8Array(), { mode: 0o755 });
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const controller = new AbortController();
    const reason = new Error("stop discovery");
    if (failure === "cancel") {
      const access = fs.access.bind(fs);
      context.mock.method(fs, "access", async (...[ino, mask, options]: Parameters<typeof fs.access>) => {
        await access(ino, mask, options);
        if (ino !== fs.root) controller.abort(reason);
      });
    }
    const shell = new Shell({ fs, commands: new CommandRegistry(), env: { PATH: "/tools" } });
    context.after(() => shell.dispose());
    const running = shell.exec("command -v job job job job", {
      signal: controller.signal,
      ...(failure === "quota" ? { limits: { maxFileSystemOperations: 5 } } : {}),
      stdout: { async write() {
        if (failure === "output") throw reason;
      } },
    });
    if (failure === "output") assert.notEqual((await running).exitCode, 0);
    else await assert.rejects(running, error => failure === "quota" ? error instanceof ShellLimitError : error === reason);
    let acquired = 0;
    for (const call of lookup.mock.calls) {
      try { await call.result; acquired++; } catch { /* Failed lookups own nothing. */ }
    }
    assert.equal(forget.mock.calls.reduce((total, call) => total + call.arguments[1], 0), acquired);
  });
}

for (const suffix of [0, 200]) {
  test(`batch discovery scans ${suffix} unused PATH components only once`, async context => {
    const path = "/bin" + Array.from({ length: suffix }, (_, index) => `:/unused${index}`).join("");
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PATH: path } });
    context.after(() => shell.dispose());
    const original = String.prototype.indexOf;
    let searches = 0;
    const indexOf = context.mock.method(String.prototype, "indexOf", function (this: string, search: string, position?: number) {
      if (this === path && search === ":") searches++;
      return original.call(this, search, position);
    });
    const operands = 100;
    let result;
    try {
      result = await shell.exec("type -P" + " bash".repeat(operands), { limits: { maxPathComponents: 1 } });
    } finally { indexOf.mock.restore(); }
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "/bin/bash\n".repeat(operands));
    assert.ok(searches <= suffix + 1 + operands, `${searches} colon searches for ${suffix + 1} fields and ${operands} operands`);
  });
}
