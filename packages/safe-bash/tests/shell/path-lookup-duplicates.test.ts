import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, removeFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const batched of [false, true]) {
  for (const copies of [1, 16, 128]) {
    test(`all-matches discovery checks ${copies} identical PATH entries once (${batched ? "batch" : "single"})`, async context => {
      const fs = createMemoryFuseFileSystem();
      const directory = "/d".repeat(24);
      await mkdirFusePath(fs, directory, { recursive: true });
      await writeFuseFile(fs, `${directory}/job`, new Uint8Array(), { mode: 0o755 });
      const lookup = context.mock.method(fs, "lookup");
      const access = context.mock.method(fs, "access");
      const shell = new Shell({ fs, commands: new CommandRegistry(), env: { PATH: Array(copies).fill(directory).join(":") } });
      context.after(() => shell.dispose());
      const result = await shell.exec(batched ? "type -ap job missing" : "type -ap job");
      assert.equal(result.stdout, `${directory}/job\n`.repeat(copies));
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, batched ? 1 : 0);
      assert.ok(lookup.mock.callCount() <= 50, `${lookup.mock.callCount()} lookups for ${copies} copies`);
      assert.equal(access.mock.calls.filter(call => call.arguments[1] === 1 && call.arguments[0] !== fs.root).length, 1);
      context.diagnostic(`${copies} copies: ${lookup.mock.callCount()} lookups, ${access.mock.callCount()} access calls`);
    });
  }
}

test("all-matches discovery preserves interleaved duplicates and their PATH spellings", async context => {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["/first", "/second", "/denied"]) {
    await mkdirFusePath(fs, directory);
    await writeFuseFile(fs, `${directory}/job`, new Uint8Array(), { mode: directory === "/denied" ? 0o644 : 0o755 });
  }
  await symlinkFusePath(fs, "/second", "/alias");
  const shell = new Shell({ fs, commands: new CommandRegistry(), cwd: "/first", env: {
    PATH: "/first:/second:/denied:/first::/missing:/alias:.:/second",
  } });
  context.after(() => shell.dispose());
  const result = await shell.exec("type -ap job");
  assert.equal(result.stdout, "/first/job\n/second/job\n/first/job\n./job\n/alias/job\n./job\n/second/job\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("duplicate executable results expire between searches in the same exec", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/job", new Uint8Array(), { mode: 0o755 });
  let probes = 0;
  const access = fs.access.bind(fs);
  context.mock.method(fs, "access", async (...args: Parameters<typeof fs.access>) => {
    if (args[0] !== fs.root && args[1] === 1 && ++probes === 2) throw new FsError("EACCES");
    return access(...args);
  });
  const shell = new Shell({ fs, commands: new CommandRegistry(), env: { PATH: "/:/" } });
  context.after(() => shell.dispose());
  const result = await shell.exec("type -ap job; type -ap job; type -ap job");
  assert.equal(result.stdout, "/job\n".repeat(5));
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(probes, 4, "successful checks are reused only within their search; denials are retried");
});

for (const mutation of ["chmod", "remove"]) {
  test(`duplicate executable searches observe ${mutation}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/job", new Uint8Array(), { mode: 0o755 });
    const commands = new CommandRegistry();
    commands.register({ name: "mutate", async execute() {
      if (mutation === "chmod") await setattrFusePath(fs, "/job", { mode: 0o644 });
      else await removeFusePath(fs, "/job");
      return { exitCode: 0 };
    } });
    const shell = new Shell({ fs, commands, env: { PATH: "/:/" } });
    context.after(() => shell.dispose());
    const result = await shell.exec("type -ap job; mutate; type -ap job");
    assert.equal(result.stdout, "/job\n/job\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 1);
  });
}

for (const tracked of [true, false]) {
  for (const mutateAfter of [1, 2]) {
    test(`duplicate checks observe ${tracked ? "tracked" : "opaque"} mutation during candidate ${mutateAfter}`, async context => {
      const backing = createMemoryFuseFileSystem();
      for (const directory of ["/first", "/second"]) {
        await mkdirFusePath(backing, directory);
        await writeFuseFile(backing, `${directory}/job`, new Uint8Array(), { mode: 0o755 });
      }
      const fs = tracked ? backing : new Proxy(backing, {
        get(target, key) { return key === "metadataRevision" ? undefined : Reflect.get(target, key); },
      });
      let probes = 0;
      const access = backing.access.bind(backing);
      context.mock.method(backing, "access", async (...args: Parameters<typeof backing.access>) => {
        await access(...args);
        if (args[0] !== backing.root && args[1] === 1 && ++probes === mutateAfter) {
          await setattrFusePath(backing, "/first/job", { mode: 0o644 });
        }
      });
      const shell = new Shell({ fs, commands: new CommandRegistry(), env: { PATH: "/first:/second:/first" } });
      context.after(() => shell.dispose());
      shell.use((_context, next) => next());
      const result = await shell.exec("type -ap job");
      assert.equal(result.stdout, "/first/job\n/second/job\n");
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    });
  }
}
