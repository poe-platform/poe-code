import { mkdirFusePath, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { PathLookup } from "../../src/shell/path-lookup.js";

test("hash -t queries only cached commands, including after deletion and reset", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/bin");
  await writeFuseFile(fs, "/bin/tool", new TextEncoder().encode("#!/bin/sh\n:"), { mode: 0o755 });
  const shell = new Shell({ fs: fs, env: { PATH: "/bin" } });
  context.after(() => shell.dispose());

  for (const setup of ["", "hash tool; hash -d tool;", "hash tool; hash -r;"]) {
    const result = await shell.exec(`${setup} hash -t tool`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("hash: tool: not found"));
  }

  const result = await shell.exec("hash tool; hash -t tool");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "/bin/tool\n");
  assert.equal(result.stderr, "");
});

test("hash -t pins a local executable without a second PATH lookup", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/one", { recursive: true });
  await writeFuseFile(fs, "/work/zz", new TextEncoder().encode("#!/bin/sh\necho cwd\n"), { mode: 0o755 });
  await writeFuseFile(fs, "/work/one/zz", new TextEncoder().encode("#!/bin/sh\necho one\n"), { mode: 0o755 });
  const shell = new Shell({ fs: fs, cwd: "/work", env: { PATH: "one" } }).register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());

  const result = await shell.exec('hash -p zz sentinel; resolved=$(hash -t sentinel); echo "resolved=$resolved"; "$resolved"');
  assert.equal(result.stdout, "resolved=./zz\ncwd\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const [target, expected] of [
  ["zz", "./zz"],
  ["one/zz", "./one/zz"],
  ["../work/zz", "./../work/zz"],
  ["./zz", "./zz"],
  ["/work/zz", "/work/zz"],
  ["missing", "missing"],
  ["plain", "plain"],
]) {
  test(`hash -t resolves ${target} without changing hash -l`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/one", { recursive: true });
    for (const path of ["/work/zz", "/work/one/zz", "/work/one/missing"]) {
      await writeFuseFile(fs, path, new TextEncoder().encode("#!/bin/sh\n:"), { mode: 0o755 });
    }
    await writeFuseFile(fs, "/work/plain", new TextEncoder().encode("#!/bin/sh\n:"), { mode: 0o644 });
    const shell = new Shell({ fs: fs, cwd: "/work", env: { PATH: "one", TARGET: target! } });
    context.after(() => shell.dispose());

    const result = await shell.exec('hash -p "$TARGET" sentinel; hash -t sentinel; hash -l; hash -p /work/zz other; hash -t sentinel other');
    assert.equal(result.stdout, `${expected}\nbuiltin hash -p '${target}' 'sentinel'\nsentinel\t${expected}\nother\t/work/zz\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}


test("hash -t shares successful relative targets across one batch", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/job", new TextEncoder().encode(":"), { mode: 0o755 });
  const shell = new Shell({ fs, cwd: "/", env: { PATH: "/bin" } });
  context.after(() => shell.dispose());
  const names = Array.from({ length: 1000 }, (_, index) => `item${index}`);
  const lookup = context.mock.method(fs, "lookup");
  const access = context.mock.method(fs, "access");
  const getattr = context.mock.method(fs, "getattr");
  const result = await shell.exec(`hash -p ./job ${names.join(" ")}; hash -t ${names.join(" ")}`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, names.map(name => `${name}\t./job\n`).join(""));
  assert.ok(lookup.mock.callCount() <= 2, `${lookup.mock.callCount()} lookups`);
  assert.ok(access.mock.callCount() <= 4, `${access.mock.callCount()} access calls`);
  assert.ok(getattr.mock.callCount() <= 3, `${getattr.mock.callCount()} getattr calls`);
  context.diagnostic(`1000 names: ${lookup.mock.callCount()} lookups, ${access.mock.callCount()} access calls, ${getattr.mock.callCount()} getattr calls`);
});

test("hash -t revalidates relative targets after changing directory and removing the file", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/other");
  await writeFuseFile(fs, "/job", new TextEncoder().encode(":"), { mode: 0o755 });
  const shell = new Shell({ fs, cwd: "/", env: { PATH: "/bin" } });
  context.after(() => shell.dispose());
  const result = await shell.exec("hash -p ./job a b; hash -t a b; cd /other; hash -t a b; cd /; hash -t a b");
  assert.equal(result.stdout, "a\t./job\nb\t./job\na\t./job\nb\t./job\n");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr.split("not found").length - 1, 2);
  const session = shell.createSession();
  assert.equal((await session.exec("hash -p ./job a b; hash -t a b")).stdout, "a\t./job\nb\t./job\n");
  await removeFusePath(fs, "/job");
  const missing = await session.exec("hash -t a b");
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr.split("not found").length - 1, 2);
});

test("hash -t keeps different relative targets and name-dependent dot searches distinct", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/bin");
  for (const path of ["/bin/a", "/bin/b", "/job", "/other"]) {
    await writeFuseFile(fs, path, new TextEncoder().encode(":"), { mode: 0o755 });
  }
  const shell = new Shell({ fs, cwd: "/", env: { PATH: ".:/bin" } });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  assert.equal((await session.exec("hash a b")).exitCode, 0);
  await writeFuseFile(fs, "/a", new TextEncoder().encode(":"), { mode: 0o755 });
  const result = await session.exec("hash -t a b a; hash -p job c e; hash -p ./other d; hash -t c d e");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a\t./a\nb\t/bin/b\na\t./a\nc\t./job\nd\t./other\ne\t./job\n");
});


test("hash -t does not reuse checks while middleware can mutate the filesystem", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/job", new TextEncoder().encode(":"), { mode: 0o755 });
  const shell = new Shell({ fs, cwd: "/", env: { PATH: "/bin" } });
  context.after(() => shell.dispose());
  shell.use(async (command, next) => {
    if (command.command === "hash" && command.args[0] === "-t") {
      const stdout = command.stdout;
      Object.assign(command, { stdout: { async write(chunk: Uint8Array) {
        await stdout.write(chunk);
        await removeFusePath(command.fs, "/job");
      } } });
    }
    return next();
  });
  const result = await shell.exec("hash -p ./job a b; hash -t a b");
  assert.equal(result.stdout, "a\t./job\n");
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("hash: b: not found"));
});


test("hash -t discards successful checks after filesystem invalidation within the batch", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/job", new TextEncoder().encode(":"), { mode: 0o755 });
  const shell = new Shell({ fs, cwd: "/", env: { PATH: "/bin" } });
  context.after(() => shell.dispose());
  const isFile = context.mock.method(PathLookup.prototype, "isFile");
  let output = "";
  const result = await shell.exec("hash -p ./job a b; hash -t a b", {
    stdout: { async write(chunk) {
      output += new TextDecoder().decode(chunk);
      await removeFusePath(fs, "/job");
      const lookup = isFile.mock.calls.at(-1)!.this;
      assert.ok(lookup instanceof PathLookup);
      lookup.invalidateSync();
    } },
  });
  assert.equal(output, "a\t./job\n");
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("hash: b: not found"));
});
