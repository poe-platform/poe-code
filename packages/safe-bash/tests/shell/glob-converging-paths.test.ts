import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

for (const count of [16, 128, 512]) test(`ordinary glob shares converging parent listings for ${count} paths`, async context => {
  const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/index.txt", new Uint8Array());
  for (let index = 0; index < count; index++) await mkdirFusePath(fs, `/work/d${index}`);
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const readdir = context.mock.method(fs, "readdir");
  try {
    const result = await shell.exec("args d*/../*.txt");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), Array.from({ length: count }, (_, index) => `d${index}/../index.txt`).sort());
    let entries = 0;
    for (const call of readdir.mock.calls) {
      const page = await call.result;
      assert.ok(page);
      entries += page.entries.length;
    }
    context.diagnostic(`${opendir.mock.callCount()} opens and ${entries} entries for ${count} output paths`);
    assert.equal(entries, count + 1);
    assert.equal(opendir.mock.callCount(), 1);
  } finally { await shell.dispose(); }
  assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
  assert.equal(forget.mock.calls.reduce((sum, call) => sum + call.arguments[1], 0), lookup.mock.callCount());
});

test("ordinary glob shares suffix matches while keeping physical symlink parents and distinct spellings", async context => {
  const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
  for (const directory of ["/work/dir", "/target/child"]) await mkdirFusePath(fs, directory, { recursive: true });
  await writeFuseFile(fs, "/work/local.txt", new Uint8Array());
  await writeFuseFile(fs, "/target/remote.txt", new Uint8Array());
  await symlinkFusePath(fs, "/target/child", "/work/dabsolute");
  await symlinkFusePath(fs, "../target/child", "/work/drelative");
  await symlinkFusePath(fs, "missing", "/work/dmissing");
  await symlinkFusePath(fs, "dloop", "/work/dloop");
  const opendir = context.mock.method(fs, "opendir");
  const from = Array.from;
  const matched: string[] = [];
  context.mock.method(Array, "from", function(...args: Parameters<typeof Array.from>) {
    if (typeof args[0] === "string" && (args[0] === "local.txt" || args[0] === "remote.txt")) matched.push(args[0]);
    return Reflect.apply(from, Array, args);
  });
  try {
    const result = await shell.exec("shopt -s extglob\nargs d*/../@(*.txt)");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["dabsolute/../remote.txt", "dir/../local.txt", "drelative/../remote.txt"]);
    assert.equal(opendir.mock.callCount(), 2);
    assert.deepEqual(matched.sort(), ["local.txt", "remote.txt"]);
  } finally { await shell.dispose(); }
});

for (const failure of ["EACCES", "EIO", "cancel"] as const) test(`converging glob still resolves each spelling and releases references after ${failure}`, async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  for (const name of ["da", "db"]) await mkdirFusePath(fs, `/work/${name}`, { recursive: true });
  await writeFuseFile(fs, "/work/index.txt", new Uint8Array());
  const original = fs.lookup;
  let retained = 0;
  const forget = context.mock.method(fs, "forget");
  const opens = context.mock.method(fs, "opendir");
  const closes = context.mock.method(fs, "releasedir");
  const controller = new AbortController();
  const reason = { cancelled: "converging traversal" };
  fs.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "db") {
      if (failure !== "cancel") throw new FsError(failure);
      controller.abort(reason);
    }
    const entry = await original(...args);
    retained++;
    return entry;
  };
  try {
    const pending = shell.exec("args d*/../*.txt", { signal: controller.signal });
    if (failure === "cancel") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, failure === "EIO" ? 1 : 0);
      assert.equal(result.stdout, failure === "EIO" ? "" : '["da/../index.txt"]');
      assert.equal(result.stderr, failure === "EIO" ? "shell: line 1: EIO: input/output error '/work/db/..'\n" : "");
    }
  } finally { await shell.dispose(); }
  assert.equal(opens.mock.callCount(), 1);
  assert.equal(closes.mock.callCount(), opens.mock.callCount());
  assert.equal(forget.mock.calls.reduce((sum, call) => sum + call.arguments[1], 0), retained);
});

for (const limit of ["maxExpansionFields", "maxExpansionBytes"] as const) test(`reused suffix matches still enforce ${limit}`, async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  for (let index = 0; index < (limit === "maxExpansionFields" ? 2 : 32); index++) await mkdirFusePath(fs, `/work/d${index}`, { recursive: true });
  for (const name of ["first.txt", "second.txt"]) await writeFuseFile(fs, `/work/${"x".repeat(100)}${name}`, new Uint8Array());
  const opens = context.mock.method(fs, "opendir");
  const closes = context.mock.method(fs, "releasedir");
  try {
    await assert.rejects(shell.exec("args d*/../*.txt", { limits: { [limit]: limit === "maxExpansionFields" ? 3 : 4096 } }), { limit });
  } finally { await shell.dispose(); }
  assert.equal(opens.mock.callCount(), 1);
  assert.equal(closes.mock.callCount(), 1);
});

test("converging listings expire before commands and later expansions", async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  for (const name of ["da", "db"]) await mkdirFusePath(fs, `/work/${name}`, { recursive: true });
  await writeFuseFile(fs, "/work/first.txt", new Uint8Array());
  const opens = context.mock.method(fs, "opendir");
  shell.register({ name: "available", execute(command) {
    const release = command.memoryBudget!.reserve(128 * 1024);
    release();
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("available d*/../*.txt", { limits: { maxMemoryBytes: 128 * 1024 } });
    assert.equal(result.exitCode, 0, result.stderr);
    await writeFuseFile(fs, "/work/second.txt", new Uint8Array());
    const later = await shell.exec("args d*/../*.txt");
    assert.equal(later.exitCode, 0, later.stderr);
    assert.deepEqual(JSON.parse(later.stdout), ["da/../first.txt", "da/../second.txt", "db/../first.txt", "db/../second.txt"]);
    assert.equal(opens.mock.callCount(), 2);
  } finally { await shell.dispose(); }
});
