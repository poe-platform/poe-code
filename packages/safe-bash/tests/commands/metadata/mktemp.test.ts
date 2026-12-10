import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { threadCpuUsage } from "node:process";
import { FsError } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell, metadataCommands, standardCommands } from "../../../src/index.js";
import { runMetadata } from "./helpers.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/tmp");
  return fs;
}

test("mktemp rejects overlong malformed names within a small CPU budget", async () => {
  const fs = await fixture();
  // Initialize command dispatch before measuring guest template handling.
  await runMetadata("mktemp", ["XX"], fs);
  for (const name of ["X".repeat(16384) + "aX", "a".repeat(8192), "é".repeat(127) + "XXX"]) {
    const started = threadCpuUsage();
    const result = await runMetadata("mktemp", [name], fs);
    const elapsed = threadCpuUsage(started);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENAMETOOLONG/u);
    assert.ok(elapsed.user + elapsed.system < 30000, "template rejection exceeds 30 ms CPU budget");
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

test("mktemp counts UTF-8 suffix bytes and replaces only the final X run", async context => {
  const fs = await fixture();
  context.mock.method(globalThis.crypto, "getRandomValues", (bytes: Uint32Array) => {
    bytes.fill(0);
    return bytes;
  });
  for (const [args, expected] of [
    [["é".repeat(126) + "XXX"], "é".repeat(126) + "aaa\n"],
    [["--suffix=" + "é".repeat(126), "XXX"], "aaa" + "é".repeat(126) + "\n"],
    [["old.XXX.new.XXXX.txt"], "old.XXX.new.aaaa.txt\n"],
  ] as const) {
    const result = await runMetadata("mktemp", args, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
  const tooLong = await runMetadata("mktemp", ["--suffix=" + "é".repeat(127), "XXX"], fs);
  assert.equal(tooLong.exitCode, 1);
  assert.match(tooLong.stderr, /ENAMETOOLONG/u);
});

test("mktemp uses unbiased Web Crypto while preserving collisions and private modes", async context => {
  const fs = await fixture();
  const original = new Uint8Array([255, 0, 1]);
  await writeFuseFile(fs, "/tmp/data.aaa", original);
  const samples = [4294967295, 0, 0, 0, 1, 1, 1];
  context.mock.method(globalThis.crypto, "getRandomValues", (bytes: Uint32Array) => {
    assert.ok(samples.length > 0);
    bytes[0] = samples.shift()!;
    return bytes;
  });
  const result = await runMetadata("mktemp", ["-p/tmp", "data.XXX"], fs, { limits: { maxAttempts: 2 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/tmp/data.bbb\n");
  assert.equal(samples.length, 0);
  assert.deepEqual(await readFuseFile(fs, "/tmp/data.aaa"), original);
  assert.equal((await statFusePath(fs, "/tmp/data.bbb")).mode! & 0o777, 0o600);
});

test("mktemp defaults create private VFS files, not host temporary files", async () => {
  const fs = await fixture();
  const names = new Set<string>();
  for (let index = 0; index < 20; index++) {
    const result = await runMetadata("mktemp", [], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /^\/tmp\/tmp\.[a-zA-Z0-9]{10}\n$/u);
    const name = result.stdout.trimEnd();
    names.add(name);
    const stat = await statFusePath(fs, name);
    assert.equal(stat.type, "file");
    assert.equal(stat.mode! & 0o777, 0o600);
    assert.equal(stat.size, 0n);
  }
  assert.equal(names.size, 20);
});

test("mktemp directory, tmpdir priority, inferred and explicit suffixes", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/work/env");
  for (const [args, pattern] of [
    [["-d", "-p", "/work", "unit.XXXXXX"], /^\/work\/unit\.[a-zA-Z0-9]{6}\n$/u],
    [["--tmpdir", "a.XXXX.json"], /^\/work\/env\/a\.[a-zA-Z0-9]{4}\.json\n$/u],
    [["--tmpdir=/tmp", "--suffix=.js", "a.XXX"], /^\/tmp\/a\.[a-zA-Z0-9]{3}\.js\n$/u],
    [["./a.XXXX.log"], /^\.\/a\.[a-zA-Z0-9]{4}\.log\n$/u],
  ] as const) {
    const result = await runMetadata("mktemp", args, fs, {}, undefined, { TMPDIR: "/work/env" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, pattern);
    const path = result.stdout.trimEnd();
    const stat = await statFusePath(fs, path.startsWith("/") ? path : `/work/${path}`);
    assert.equal(stat.mode! & 0o777, args.some(argument => argument === "-d") ? 0o700 : 0o600);
  }
});

test("mktemp -t uses TMPDIR before -p and defaults to the virtual /tmp", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/work/env");
  for (const [args, env, parent, type] of [
    [["-t", "audit.XXXXXX"], { TMPDIR: "/work/env" }, "/work/env", "file"],
    [["-t", "-p/work", "audit.XXXXXX"], { TMPDIR: "/work/env" }, "/work/env", "file"],
    [["-p/work", "-t", "audit.XXXXXX"], { TMPDIR: "/work/env" }, "/work/env", "file"],
    [["-t", "-p/work", "audit.XXXXXX"], {}, "/work", "file"],
    [["-dt", "audit.XXXXXX"], {}, "/tmp", "directory"],
    [["-t"], {}, "/tmp", "file"],
  ] as const) {
    const result = await runMetadata("mktemp", args, fs, {}, undefined, env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const path = result.stdout.trimEnd();
    assert.ok(path.startsWith(`${parent}/${args.length === 1 ? "tmp." : "audit."}`));
    const stat = await statFusePath(fs, path);
    assert.equal(stat.type, type);
    assert.equal(stat.mode! & 0o777, type === "directory" ? 0o700 : 0o600);
  }
});

test("mktemp -t creates a file through exported TMPDIR and command substitution", async () => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands()).use(metadataCommands());
  try {
    const result = await shell.exec('mkdir -m 755 owned; TMPDIR=owned; export TMPDIR; result=$(mktemp -t audit.XXXXXX); status=$?; if test "$status" -eq 0; then test -f "$result" && printf "FILE\\n"; fi; exit "$status"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "FILE\n");
    assert.equal(result.stderr, "");
    const entries = await readFuseDirectory(fs, "/work/owned");
    assert.equal(entries.length, 1);
    assert.equal((await statFusePath(fs, `/work/owned/${Buffer.from(entries[0]!.name).toString()}`)).mode! & 0o777, 0o600);
  } finally { await shell.dispose(); }
});

test("mktemp -t rejects directory components without creating entries", async () => {
  const fs = await fixture();
  for (const template of ["./audit.XXXXXX", "sub/audit.XXXXXX", "/audit.XXXXXX"]) {
    const result = await runMetadata("mktemp", ["-t", template], fs);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("directory separator"), result.stderr);
  }
  assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

test("mktemp dry-run reserves nothing and does not require permissions support", async () => {
  const backing = await fixture();
  const fs = new Proxy(backing, { get(target, property) {
    if (property === "lookup") return async (...args: Parameters<FuseFileSystem["lookup"]>) => { const entry = await target.lookup(...args); return { ...entry, attr: { ...entry.attr, permissions: false } }; };
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const result = await runMetadata("mktemp", ["-u", "-p", "/tmp", "name.XXXX"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseDirectory(backing, "/tmp"), []);
  const creation = await runMetadata("mktemp", [], fs);
  assert.equal(creation.exitCode, 1);
  assert.match(creation.stderr, /ENOTSUP/u);
  assert.deepEqual(await readFuseDirectory(backing, "/tmp"), []);
});

test("mktemp collision retries use exclusive creation and preserve the competing file", async () => {
  const backing = await fixture();
  const attempts: string[] = [];
  const fs: FuseFileSystem = new Proxy(backing, { get(target, property) {
    if (property === "create") return async (...args: Parameters<NonNullable<FuseFileSystem["create"]>>) => {
      const path = `${new TextDecoder().decode((await target.getpath!(args[0])).bytes()).replace(/\/$/u, "")}/${new TextDecoder().decode(args[1])}`;
      const options = args[2];
      attempts.push(path);
      assert.equal(options?.flag, "wx");
      assert.equal(options?.mode, 0o600);
      if (attempts.length === 1) {
        await writeFuseFile(backing, path, Uint8Array.of(1, 255));
        throw new FsError("EEXIST", { path });
      }
      return target.create!(...args);
    };
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const result = await runMetadata("mktemp", ["-p/tmp", "data.XXXXXX"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(attempts.length, 2);
  assert.deepEqual(await readFuseFile(backing, attempts[0]!), Uint8Array.of(1, 255));
  assert.equal(result.stdout, `${attempts[1]}\n`);
});

test("mktemp bounds collisions, reports quiet failure, and preserves cancellation", async () => {
  const backing = await fixture();
  let calls = 0;
  const fs = new Proxy(backing, { get(target, property) {
    if (property === "create") return async () => { calls++; throw new FsError("EEXIST"); };
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const result = await runMetadata("mktemp", ["-q"], fs, { limits: { maxAttempts: 3 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(calls, 3);
  const controller = new AbortController();
  const reason = new Error("stop temporary creation");
  controller.abort(reason);
  await assert.rejects(runMetadata("mktemp", [], fs, {}, controller.signal), error => error === reason);
  assert.equal(calls, 3);
});

test("mktemp refuses malformed templates and preflights output quota before creation", async () => {
  const fs = await fixture();
  for (const args of [["xx.XX"], ["a.XXX.fooXX"], ["-p/tmp", "/absolute.XXX"], ["--suffix=/bad", "a.XXX"], ["--suffix=.txt", "a.XXX.old"], ["a\0.XXX"], ["first.XXX", "second.XXX"]]) {
    assert.equal((await runMetadata("mktemp", args, fs)).exitCode, 1, JSON.stringify(args));
  }
  const limited = await runMetadata("mktemp", [], fs, { limits: { maxOutputBytes: 1 } });
  assert.equal(limited.exitCode, 1);
  assert.match(limited.stderr, /limit/u);
  assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

test("mktemp creates its default temporary directory in the VFS", async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await runMetadata("mktemp", [], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, result.stdout.trimEnd())).type, "file");
  assert.equal((await statFusePath(fs, "/tmp")).type, "directory");
});

test("mktemp output failure is not retried as a creation collision", async () => {
  const fs = await fixture();
  const result = await runMetadata("mktemp", [], fs, {}, undefined, {}, async () => { throw new FsError("EEXIST", { syscall: "write stdout" }); });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EEXIST/u);
  assert.equal(result.stdout, "");
  assert.equal((await readFuseDirectory(fs, "/tmp")).length, 1);
});

test("mktemp cancellation inside exclusive creation preserves the abort reason", async () => {
  const backing = await fixture();
  const controller = new AbortController();
  const reason = new FsError("EEXIST", { message: "abort is not a collision" });
  let calls = 0;
  const fs = new Proxy(backing, { get(target, property) {
    if (property === "create") return async (...args: Parameters<NonNullable<FuseFileSystem["create"]>>) => {
      const options = args[2];
      calls++;
      assert.equal(options?.signal, controller.signal);
      controller.abort(reason);
      throw reason;
    };
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  await assert.rejects(runMetadata("mktemp", [], fs, {}, controller.signal), error => error === reason);
  assert.equal(calls, 1);
  assert.deepEqual(await readFuseDirectory(backing, "/tmp"), []);
});

test("mktemp directory collisions never remove a competing nonempty directory", async () => {
  const backing = await fixture();
  const attempted: string[] = [];
  const fs = new Proxy(backing, { get(target, property) {
    if (property === "mkdir") return async (...args: Parameters<NonNullable<FuseFileSystem["mkdir"]>>) => {
      const path = `${new TextDecoder().decode((await target.getpath!(args[0])).bytes()).replace(/\/$/u, "")}/${new TextDecoder().decode(args[1])}`;
      attempted.push(path);
      assert.equal(args[2], 0o700);
      if (attempted.length === 1) {
        await mkdirFusePath(backing, path);
        await writeFuseFile(backing, `${path}/kept`, Uint8Array.of(7));
        throw new FsError("EEXIST");
      }
      return target.mkdir!(...args);
    };
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const result = await runMetadata("mktemp", ["-d"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(attempted.length, 2);
  assert.deepEqual(await readFuseFile(backing, `${attempted[0]}/kept`), Uint8Array.of(7));
});

for (const directory of [false, true]) {
  test(`mktemp creates private ${directory ? "directory" : "file"} modes in memory VFS`, async () => {
    const fs = await fixture();
    const result = await runMetadata("mktemp", [...directory ? ["-d"] : [], "-p", "/work", "virtual.XXXXXX"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    const stat = await statFusePath(fs, result.stdout.trimEnd());
    assert.equal(stat.mode! & 0o777, directory ? 0o700 : 0o600);
    assert.equal(stat.type === "directory", directory);
  });
}
