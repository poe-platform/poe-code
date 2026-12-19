import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { setup } from "./helpers.js";

for (const depth of [32, 64, 128]) test(`no-match globstar uses linear lookups at depth ${depth}`, async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, `/work${"/d".repeat(depth)}`, { recursive: true });
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  const { shell } = setup({ fs, cwd: "/work" });
  try {
    const result = await shell.exec('shopt -s globstar nullglob; set -- **/*.csv; say "$#"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "0\n");
    assert.equal(result.stderr, "");
    assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), lookup.mock.callCount());
    assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
    context.diagnostic(`${lookup.mock.callCount()} lookups at depth ${depth}`);
    assert(lookup.mock.callCount() <= depth + 10, `${lookup.mock.callCount()} lookups at depth ${depth}`);
  } finally { await shell.dispose(); }
});

test("wildcard globstar roots share their type check with directory traversal", async context => {
  const { fs, shell } = setup({ cwd: "/" });
  const directories = 500;
  for (let index = 0; index < directories; index++) await mkdirFusePath(fs, `/d${index}`);
  const lookup = fs.lookup;
  let retained = 0;
  const roots: string[] = [];
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    retained++;
    roots.push(new TextDecoder().decode(args[1]));
    return entry;
  });
  const forget = context.mock.method(fs, "forget");
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  try {
    const result = await shell.exec('shopt -s globstar nullglob; set -- d*/**/*.csv; say "$#"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "0\n");
    assert.equal(result.stderr, "");
    assert.equal(roots.length, directories, "each wildcard root needs only one lookup");
    assert.equal(new Set(roots).size, directories);
    assert.equal(opendir.mock.callCount(), directories + 1);
  } finally { await shell.dispose(); }
  assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), retained);
  assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
});

for (const failure of ["provider", "limit", "cancel"] as const) test(`globstar releases retained traversal references after ${failure} failure`, async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, `/work${"/d".repeat(8)}`, { recursive: true });
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  const readdir = fs.readdir;
  const controller = new AbortController();
  const reason = { cancelled: "recursive directory traversal" };
  let reads = 0;
  fs.readdir = async (...args) => {
    if (++reads === 5) {
      if (failure === "provider") throw new FsError("EIO", { message: "directory failed" });
      if (failure === "cancel") controller.abort(reason);
    }
    return readdir(...args);
  };
  const { shell } = setup({ fs, cwd: "/work" });
  try {
    const pending = shell.exec("shopt -s globstar nullglob; args **/*.csv", {
      signal: controller.signal,
      ...(failure === "limit" ? { limits: { maxGlobstarEntries: 4 } } : {}),
    });
    if (failure === "provider") {
      const result = await pending;
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /directory failed/u);
    } else await assert.rejects(pending, error => failure === "cancel" ? error === reason : error instanceof FsError && error.code === "EFBIG");
    assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), lookup.mock.callCount());
    assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
  } finally { await shell.dispose(); }
});

for (const limit of ["components", "bytes"] as const) test(`relative glob descent preserves full pathname ${limit} limits`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/d/d/d", { recursive: true });
  if (limit === "bytes") Object.defineProperty(fs, "pathLimits", { value: { maxPathBytes: 8 } });
  const { shell } = setup({ fs, cwd: "/work" });
  try {
    const result = await shell.exec("shopt -s globstar nullglob; args **/*.csv", {
      ...(limit === "components" ? { limits: { maxPathnameComponents: 3 } } : {}),
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /ENAMETOOLONG/u);
  } finally { await shell.dispose(); }
});

test("nonterminal globstar skips regular files within its expansion allowance", async () => {
  const directory = `/${"x".repeat(220)}`;
  const { fs, shell } = setup({ cwd: "/" });
  try {
    await mkdirFusePath(fs, directory);
    for (let index = 0; index < 100; index++) {
      await writeFuseFile(fs, `${directory}/data${index}`, new Uint8Array());
    }
    const limits = { maxExpansionBytes: 32_000 };
    for (const pattern of [`${directory}/absent*`, `${directory}/**/absent`]) {
      const result = await shell.exec(`shopt -s globstar nullglob; args ${pattern}`, { limits });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "[]");
      assert.equal(result.stderr, "");
    }
    await assert.rejects(shell.exec(`shopt -s globstar nullglob; args ${directory}/**/absent`, {
      limits: { ...limits, maxGlobstarEntries: 99 },
    }), error => error instanceof FsError && error.code === "EFBIG");

    await mkdirFusePath(fs, `${directory}/nested`);
    await writeFuseFile(fs, `${directory}/nested/absent`, new Uint8Array());
    const result = await shell.exec(`shopt -s globstar nullglob; args ${directory}/**/absent`, { limits });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, JSON.stringify([`${directory}/nested/absent`]));
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});
