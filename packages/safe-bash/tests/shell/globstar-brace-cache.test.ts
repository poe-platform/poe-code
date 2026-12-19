import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

test("literal globstar alternatives share tree listings as extension counts grow", async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  const expected = [];
  for (let index = 0; index < 64; index++) {
    const directory = `d${String(index).padStart(2, "0")}`;
    await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
    await writeFuseFile(fs, `/work/${directory}/row.a`, new Uint8Array());
    expected.push(`${directory}/row.a`);
  }
  const probes = (["opendir", "readdir", "releasedir"] as const).map(method => context.mock.method(fs, method));
  for (const count of [1, 4, 16]) {
    const letters = "abcdefghijklmnop".slice(0, count);
    for (const extension of [`[${letters}]`, count === 1 ? "a" : `{${[...letters].join(",")}}`]) {
      for (const probe of probes) probe.mock.resetCalls();
      const result = await shell.exec(`shopt -s globstar nullglob; args **/*.${extension}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected);
      for (const probe of probes) assert.equal(probe.mock.callCount(), 65, extension);
    }
  }
});

for (const option of ["", "nullglob", "failglob"]) test(`cached recursive alternatives preserve order, duplicates and ${option || "literal fallback"}`, async context => {
  const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/sub", { recursive: true });
  for (const name of ["z.b", "b.a", "a.a", "sub/c.a"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
  const result = await shell.exec(`shopt -s globstar ${option}; args **/*.{b,a,a,missing}`);
  assert.equal(result.exitCode, option === "failglob" ? 1 : 0);
  if (option === "failglob") {
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("no match: **/*.missing"), result.stderr);
  } else {
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["z.b", "a.a", "b.a", "sub/c.a", "a.a", "b.a", "sub/c.a", ...(option ? [] : ["**/*.missing"])]);
  }
  await writeFuseFile(fs, "/work/sub/new.missing", new Uint8Array());
  assert.equal((await shell.exec("shopt -s globstar; args **/*.{b,missing}")).stdout, '["z.b","sub/new.missing"]');
});

test("recursive listing reuse still charges every alternative's entry budget", async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/row.a", new Uint8Array());
  assert.equal((await shell.exec("shopt -s globstar; args **/*.{a,a}", { limits: { maxGlobstarEntries: 2 } })).stdout, '["row.a","row.a"]');
  await assert.rejects(shell.exec("shopt -s globstar; args **/*.{a,a}", { limits: { maxGlobstarEntries: 1 } }), error => error instanceof FsError && error.code === "EFBIG");
});

for (const source of [
  'args **/*.{a,$(>sub/new.b; say b)}',
  'args **/*.{a,${missing:-$(>sub/new.b; say b)}}',
  'args **/*.{a,b} $(>sub/new.b) **/*.{a,b}',
]) test(`recursive listings expire before filesystem substitutions: ${source}`, async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/sub", { recursive: true });
  await writeFuseFile(fs, "/work/sub/row.a", new Uint8Array());
  const result = await shell.exec(`shopt -s globstar nullglob; ${source}`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [...(source.includes("$(>sub/new.b)") ? ["sub/row.a"] : []), "sub/row.a", "sub/new.b"]);
});

test("recursive listings stay bounded and release memory before command invocation", async context => {
  const { fs, shell, commands } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  const names = Array.from({ length: 100 }, (_, index) => `f${index}-${"x".repeat(180)}`);
  for (const directory of ["a", "b"]) {
    await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
    for (const name of names) await writeFuseFile(fs, `/work/${directory}/${name}`, new Uint8Array());
  }
  let calls = 0;
  commands.register({ name: "available", execute(command) {
    const release = command.memoryBudget!.reserve(256 * 1024);
    release();
    calls++;
    return { exitCode: 0 };
  } });
  const opens = context.mock.method(fs, "opendir");
  const closes = context.mock.method(fs, "releasedir");
  const result = await shell.exec("shopt -s globstar nullglob; available **/*.{x,y}", { limits: { maxMemoryBytes: 256 * 1024 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(calls, 1);
  // Only one child listing fits alongside the root in the existing 64 KiB cache.
  assert.equal(opens.mock.callCount(), 4);
  assert.equal(closes.mock.callCount(), 4);
});

for (const failure of ["provider", "cancel"] as const) test(`recursive brace listings release references after ${failure} failure`, async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/a/deep", { recursive: true });
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const opens = context.mock.method(fs, "opendir");
  const closes = context.mock.method(fs, "releasedir");
  const read = fs.readdir;
  const controller = new AbortController();
  const reason = { cancelled: "recursive brace read" };
  let reads = 0;
  context.mock.method(fs, "readdir", async (...args: Parameters<typeof read>) => {
    if (++reads === 3) {
      if (failure === "provider") throw new FsError("EIO");
      controller.abort(reason);
    }
    return read(...args);
  });
  const pending = shell.exec("shopt -s globstar nullglob; args **/*.{a,b}", { signal: controller.signal });
  if (failure === "cancel") await assert.rejects(pending, error => error === reason);
  else {
    const result = await pending;
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("EIO"), result.stderr);
  }
  assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), lookup.mock.callCount());
  assert.equal(closes.mock.callCount(), opens.mock.callCount());
  assert.equal((await shell.exec("shopt -s globstar nullglob; args **/*.{a,b}")).stdout, "[]");
});
