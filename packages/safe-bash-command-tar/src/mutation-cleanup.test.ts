import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], registerCleanup?: CommandContext["registerCleanup"]) {
  const values = createCommandArguments(args);
  let stderr = "";
  const result = await createTarCommand({ limits: { maxBufferedFileBytes: 1 } }).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
    ...(registerCleanup ? { registerCleanup } : {}),
  });
  return { ...result, stderr };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

for (const timing of ["acquire", "write"] as const) test(`tar mutation registered cleanup drains ${timing} before removing staging`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array(4096).fill(42));
  assert.equal((await run(fs, ["-cf", "/archive.tar", "a"])).exitCode, 0);
  const original = await readFuseFile(fs, "/archive.tar");
  const reached = deferred();
  const release = deferred();
  const callbacks: Array<() => void | Promise<void>> = [];
  let removed = 0, acquired = 0;
  let busy = false;
  const view = new Proxy(fs, { get(target, property) {
    if (property === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const file = await fs.createAnonymous!(...args);
      acquired++;
      if (timing === "acquire") { busy = true; reached.resolve(); await release.promise; busy = false; }
      return file;
    };
    if (property === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      if (timing === "write") { busy = true; reached.resolve(); await release.promise; busy = false; }
      return fs.write!(...args);
    };
    if (property === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      assert.equal(busy, false, "released handle with admitted work still in flight");
      if ((await fs.getattr(args[0], args[1])).nlink === 0n) removed++;
      return fs.release(...args);
    };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = run(view, ["-rf", "/archive.tar", "a"], cleanup => { callbacks.push(cleanup); });
  await reached.promise;
  if (!callbacks.length) { release.resolve(); await result; assert.fail("mutation did not register cleanup before acquisition"); }
  const cleanup = callbacks[0]!();
  assert.ok(cleanup instanceof Promise);
  assert.equal(callbacks[0]!(), cleanup, "concurrent cleanup must share completion");
  let cleaned = false;
  void cleanup.then(() => { cleaned = true; });
  await Promise.resolve();
  assert.equal(cleaned, false);
  assert.equal(removed, 0);
  release.resolve();
  await cleanup;
  assert.equal((await result).exitCode, 2);
  assert.equal(removed, acquired, "every admitted stage is removed exactly once");
  assert.deepEqual(await readFuseFile(fs, "/archive.tar"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a", "archive.tar"]);
});

for (const prefix of [[31, 139], [66, 90, 104], [253, 55, 122, 88, 90, 0]]) test(`tar mutation diagnoses compressed input ${prefix[0]}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/archive.tar", Uint8Array.from([...prefix, ...new Array<number>(1024).fill(0)]));
  const original = await readFuseFile(fs, "/archive.tar");
  const result = await run(fs, ["--delete", "-f", "/archive.tar", "a"]);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /cannot modify compressed archives/);
  assert.deepEqual(await readFuseFile(fs, "/archive.tar"), original);
});

test("tar cleanup drains the input-budget scope before its backing scope", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array(4096));
  const entered = deferred();
  const released = deferred();
  const callbacks: Array<() => void | Promise<void>> = [];
  const command = createTarCommand({ limits: { maxBufferedFileBytes: 1 } }).execute({
    command: "tar", args: ["-cf", "-", "a"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""),
    stdout: { async write() { entered.resolve(); await released.promise; } },
    stderr: { async write() {} }, signal: new AbortController().signal,
    inputBudget: { maxBytes: Infinity, check() {} },
    registerCleanup: close => { callbacks.push(close); },
  });
  const settled = assert.rejects(Promise.resolve(command), /tar command finished/);
  await entered.promise;
  try { await Promise.all(callbacks.map(close => close())); }
  finally { released.resolve(); await settled; }
  assert.equal((await readFuseFile(fs, "/a")).byteLength, 4096);
});

test("tar mutation rejects malformed trailing records before publication", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", Uint8Array.of(42));
  assert.equal((await run(fs, ["-cf", "/archive.tar", "a"])).exitCode, 0);
  const archive = await readFuseFile(fs, "/archive.tar");
  const nonzero = new Uint8Array(512);
  nonzero[0] = 1;
  for (const [suffix, diagnostic] of [
    [Uint8Array.of(0), "truncated archive trailing record"],
    [nonzero, "nonzero trailing archive data or concatenated archive is unsupported"],
    [archive, "nonzero trailing archive data or concatenated archive is unsupported"],
  ] as const) {
    const malformed = new Uint8Array(archive.length + suffix.length);
    malformed.set(archive);
    malformed.set(suffix, archive.length);
    for (const args of [
      ["-rf", "/archive.tar", "a"], ["-uf", "/archive.tar", "a"],
      ["--delete", "-f", "/archive.tar", "a"], ["-Af", "/destination.tar", "/archive.tar"],
    ]) {
      await writeFuseFile(fs, "/archive.tar", malformed);
      await writeFuseFile(fs, "/destination.tar", archive);
      const result = await run(fs, args);
      assert.deepEqual([result.exitCode, result.stderr], [2, "tar: " + diagnostic + "\n"], args.join(" "));
      assert.deepEqual(await readFuseFile(fs, "/archive.tar"), malformed);
      assert.deepEqual(await readFuseFile(fs, "/destination.tar"), archive);
    }
  }
});
