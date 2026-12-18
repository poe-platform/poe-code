import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

for (const depth of [0, 16, 64]) test(`ordinary glob shares sibling parents at depth ${depth}`, async context => {
  const cwd = "/d".repeat(depth) || "/";
  const { fs, shell } = setup({ cwd });
  if (depth) await mkdirFusePath(fs, cwd, { recursive: true });
  const siblings = 128;
  for (let index = 0; index < siblings; index++) await mkdirFusePath(fs, `${cwd}/job${index}`);
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  try {
    const result = await shell.exec('shopt -s nullglob; set -- job*/missing*; say "$# $1"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "0 \n");
    const count = lookup.mock.callCount();
    context.diagnostic(`${count} lookups for ${siblings} siblings at depth ${depth}`);
    assert(count <= siblings + depth * 3, `${count} lookups exceed siblings + three parent walks`);
    assert.equal(opendir.mock.callCount(), siblings + 1);
  } finally { await shell.dispose(); }
  assert.equal(forget.mock.calls.reduce((sum, call) => sum + call.arguments[1], 0), lookup.mock.callCount());
  assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
});

for (const cwd of ["/work/real", "/work/alias"]) test(`ordinary glob follows sibling symlinks from ${cwd}`, async () => {
  const { fs, shell } = setup({ cwd, env: { LC_ALL: "C" } });
  await mkdirFusePath(fs, "/work/real/jobdir", { recursive: true });
  await mkdirFusePath(fs, "/target");
  await mkdirFusePath(fs, "/work/target");
  await writeFuseFile(fs, "/target/absolute", new Uint8Array());
  await writeFuseFile(fs, "/work/target/relative", new Uint8Array());
  await writeFuseFile(fs, "/work/real/jobdir/plain", new Uint8Array());
  await symlinkFusePath(fs, "/target", "/work/real/jobabsolute");
  await symlinkFusePath(fs, "../target", "/work/real/jobrelative");
  await symlinkFusePath(fs, "missing", "/work/real/jobmissing");
  await symlinkFusePath(fs, "jobloop", "/work/real/jobloop");
  await symlinkFusePath(fs, "real", "/work/alias");
  try {
    const result = await shell.exec("args job*/*");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["jobabsolute/absolute","jobdir/plain","jobrelative/relative"]');
  } finally { await shell.dispose(); }
});

test("ordinary glob changes shared parents between sibling groups", async context => {
  const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
  const expected: string[] = [];
  for (const group of ["a", "b"]) for (const job of ["joba", "jobb"]) {
    const directory = `${group}/${job}`;
    await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
    await writeFuseFile(fs, `/work/${directory}/leaf`, new Uint8Array());
    expected.push(`${directory}/leaf`);
  }
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  try {
    const result = await shell.exec("args */job*/*");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  } finally { await shell.dispose(); }
  assert.equal(forget.mock.calls.reduce((sum, call) => sum + call.arguments[1], 0), lookup.mock.callCount());
});

for (const failure of ["EIO", "cancel"] as const) test(`ordinary glob releases opened sibling directories after read ${failure}`, async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/joba", { recursive: true });
  await mkdirFusePath(fs, "/work/jobb");
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  const readdir = fs.readdir;
  const controller = new AbortController();
  const reason = { cancelled: "sibling read" };
  let reads = 0;
  fs.readdir = async (...args) => {
    if (++reads === 3) {
      if (failure === "EIO") throw new FsError("EIO");
      controller.abort(reason);
    }
    return readdir(...args);
  };
  try {
    const pending = shell.exec("args job*/*", { signal: controller.signal });
    if (failure === "cancel") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "shell: line 1: EIO: input/output error\n");
    }
  } finally { await shell.dispose(); }
  assert.equal(forget.mock.calls.reduce((sum, call) => sum + call.arguments[1], 0), lookup.mock.callCount());
  assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
});

for (const failure of ["EACCES", "EIO", "cancel"] as const) test(`ordinary glob releases sibling parents after ${failure}`, async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/joba", { recursive: true });
  await mkdirFusePath(fs, "/work/jobb");
  await writeFuseFile(fs, "/work/joba/leaf", new Uint8Array());
  const lookup = fs.lookup;
  let retained = 0;
  const forget = context.mock.method(fs, "forget");
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  const controller = new AbortController();
  const reason = { cancelled: "sibling traversal" };
  fs.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "jobb") {
      if (failure !== "cancel") throw new FsError(failure);
      controller.abort(reason);
    }
    const entry = await lookup(...args);
    retained++;
    return entry;
  };
  try {
    const pending = shell.exec("args job*/*", { signal: controller.signal });
    if (failure === "cancel") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, failure === "EIO" ? 1 : 0);
      assert.equal(result.stdout, failure === "EIO" ? "" : '["joba/leaf"]');
      if (failure === "EIO") assert.equal(result.stderr, "shell: line 1: EIO: input/output error '/work/jobb'\n");
      else assert.equal(result.stderr, "");
    }
  } finally { await shell.dispose(); }
  assert.equal(forget.mock.calls.reduce((sum, call) => sum + call.arguments[1], 0), retained);
  assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
});

for (const limit of ["bytes", "components"]) test(`ordinary glob preserves full path ${limit} limits`, async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/joba", { recursive: true });
  await mkdirFusePath(fs, "/work/jobb");
  Object.defineProperty(fs, "pathLimits", { value: limit === "bytes" ? { maxPathBytes: 6 } : { maxPathComponents: 1 } });
  try {
    const result = await shell.exec("args job*/*");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /ENAMETOOLONG/u);
  } finally { await shell.dispose(); }
});
