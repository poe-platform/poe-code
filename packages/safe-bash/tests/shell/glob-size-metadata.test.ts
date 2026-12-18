import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

for (const depth of [0, 16, 64]) test(`GLOBSORT size reuses the parent at depth ${depth}`, async context => {
  const cwd = "/d".repeat(depth) || "/";
  const { fs, shell } = setup({ cwd });
  if (depth) await mkdirFusePath(fs, cwd, { recursive: true });
  const count = 128;
  for (let index = 0; index < count; index++) {
    await writeFuseFile(fs, `${cwd}/file${index}`, new Uint8Array(count - index));
  }
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  try {
    const lookups: number[] = [];
    for (const sort of ["name", "size"]) {
      const before = lookup.mock.callCount();
      const result = await shell.exec(`GLOBSORT=${sort}; set -- file*; say "$# $1"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${count} file${sort === "name" ? 0 : count - 1}\n`);
      lookups.push(lookup.mock.callCount() - before);
    }
    const additional = lookups[1]! - lookups[0]!;
    context.diagnostic(`${additional} additional size lookups at depth ${depth}`);
    assert(additional <= count + depth, `${additional} additional lookups exceed ${count} entries + depth ${depth}`);
  } finally { await shell.dispose(); }
  assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), lookup.mock.callCount());
});

for (const cwd of ["/work/real", "/work/alias"]) test(`GLOBSORT size preserves symlink targets from ${cwd}`, async () => {
  const { fs, shell } = setup({ cwd, env: { LC_ALL: "C" } });
  await mkdirFusePath(fs, "/work/real", { recursive: true });
  await writeFuseFile(fs, "/target", new Uint8Array(4));
  await writeFuseFile(fs, "/work/target", new Uint8Array(2));
  await writeFuseFile(fs, "/work/real/plain.log", new Uint8Array(3));
  await symlinkFusePath(fs, "/target", "/work/real/absolute.log");
  await symlinkFusePath(fs, "../target", "/work/real/relative.log");
  await symlinkFusePath(fs, "missing", "/work/real/missing.log");
  await symlinkFusePath(fs, "real", "/work/alias");
  try {
    const result = await shell.exec("GLOBSORT=size; args *.log");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["missing.log","relative.log","plain.log","absolute.log"]');
  } finally { await shell.dispose(); }
});

for (const failure of ["provider", "cancel", "missing"] as const) test(`GLOBSORT releases parent references after ${failure}`, async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/a.log", new Uint8Array(2));
  await writeFuseFile(fs, "/work/b.log", new Uint8Array(1));
  const lookup = fs.lookup;
  const forget = context.mock.method(fs, "forget");
  const controller = new AbortController();
  const reason = { cancelled: "size metadata" };
  let retained = 0;
  fs.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "b.log") {
      if (failure === "provider") throw new FsError("EIO", { message: "metadata failed" });
      if (failure === "missing") throw new FsError("ENOENT");
      controller.abort(reason);
    }
    const entry = await lookup(...args);
    retained++;
    return entry;
  };
  try {
    const pending = shell.exec("GLOBSORT=size; args *.log", { signal: controller.signal });
    if (failure === "cancel") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      if (failure === "provider") {
        assert.equal(result.exitCode, 1);
        assert.equal(result.stderr, "shell: line 1: EIO: metadata failed '/work/b.log'\n");
      } else {
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, '["b.log","a.log"]');
      }
    }
  } finally { await shell.dispose(); }
  assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), retained);
});

for (const limit of ["components", "bytes"] as const) test(`GLOBSORT size preserves full path ${limit} limits`, async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/a.log", new Uint8Array(2));
  await writeFuseFile(fs, "/work/b.log", new Uint8Array(1));
  Object.defineProperty(fs, "pathLimits", { value: limit === "bytes" ? { maxPathBytes: 6 } : { maxPathComponents: 1 } });
  try {
    const result = await shell.exec("GLOBSORT=size; args *.log");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /ENAMETOOLONG/u);
  } finally { await shell.dispose(); }
});
