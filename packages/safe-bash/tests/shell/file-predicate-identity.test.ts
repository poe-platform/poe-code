import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evaluateFilePredicate } from "../../src/commands/file-predicates.js";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

test("missing left operands skip right lookups unless comparing older-than", async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  const directory = "/d".repeat(64);
  await mkdirFusePath(fs, directory, { recursive: true });
  await writeFuseFile(fs, `${directory}/file`, new Uint8Array([1]));
  await shell.exec(":");
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  for (const [expression, exitCode, lookups, forgotten] of [
    ["-e /missing", 1, 64, 0],
    [`/missing -nt ${directory}/file`, 1, 64, 0],
    [`/missing -ef ${directory}/file`, 1, 64, 0],
    [`/missing -ot ${directory}/file`, 0, 4224, 4160],
    [`/dev/fd/9 -nt ${directory}/file`, 1, 0, 0],
    [`/dev/fd/9 -ef ${directory}/file`, 1, 0, 0],
  ] as const) {
    lookup.mock.resetCalls();
    forget.mock.resetCalls();
    const result = await shell.exec(`for i in {1..64}; do [[ ${expression} ]]; done`);
    assert.equal(result.exitCode, exitCode, expression);
    assert.equal(result.stdout, "", expression);
    assert.equal(result.stderr, "", expression);
    assert.equal(lookup.mock.callCount(), lookups, expression);
    assert.equal(forget.mock.callCount(), forgotten, expression);
  }
});

test("decided file comparisons still expand both operands", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  for (const operator of ["-nt", "-ef"]) {
    const result = await shell.exec(`[[ $(err left; say /missing) ${operator} $(err right; say /file) ]]`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "left\nright\n");
  }
});

test("decided file comparisons preserve left errors and cancellation", async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  for (const operator of ["-nt", "-ef"]) {
    for (const code of ["ENOENT", "ENOTDIR", "EACCES", "ELOOP", "EIO"] as const) {
      const error = new FsError(code);
      const lookup = t.mock.method(fs, "lookup", async () => { throw error; });
      const context = { fs, cwd: "/", signal: new AbortController().signal };
      if (code === "EIO") await assert.rejects(evaluateFilePredicate(context, operator, "/left", "/right"), { code });
      else assert.equal(await evaluateFilePredicate(context, operator, "/left", "/right"), false);
      assert.equal(lookup.mock.callCount(), 1);
      lookup.mock.restore();
    }
    const controller = new AbortController();
    const reason = new FsError("ENOENT");
    const lookup = t.mock.method(fs, "lookup", async () => { controller.abort(reason); throw reason; });
    await assert.rejects(evaluateFilePredicate({ fs, cwd: "/", signal: controller.signal }, operator, "/left", "/right"), error => error === reason);
    lookup.mock.restore();
  }
});

test("same-file comparisons resolve each operand once and release every lookup", async t => {
  const { fs, shell } = setup({ cwd: "/a/b/c/d" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/a/b/c/d", { recursive: true });
  await writeFuseFile(fs, "/a/b/c/d/first", new Uint8Array([1]));
  await writeFuseFile(fs, "/a/b/c/d/second", new Uint8Array([1]));
  await shell.exec(":");
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  const result = await shell.exec("for i in {1..100}; do [[ first -ef second ]]; done");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  // Each execution also resolves the four-component working directory.
  assert.equal(lookup.mock.callCount(), 1004);
  assert.equal(forget.mock.callCount(), 1004);
});

test("same-file comparisons preserve aliases and missing-file results", async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  await linkFusePath(fs, "/file", "/hardlink");
  await symlinkFusePath(fs, "file", "/symlink");
  await symlinkFusePath(fs, "missing", "/dangling");
  await symlinkFusePath(fs, "loop", "/loop");
  for (const [left, right, expected] of [
    ["file", "file", 0], ["file", "hardlink", 0], ["symlink", "file", 0],
    ["missing", "file", 1], ["file", "missing", 1], ["missing", "missing", 1],
    ["file/child", "file", 1], ["file", "file/child", 1],
    ["dangling", "file", 1], ["file", "dangling", 1],
    ["loop", "file", 1], ["file", "loop", 1],
  ] as const) {
    const source = `[[ ${left} -ef ${right} ]]`;
    const result = await shell.exec(source);
    assert.equal(result.exitCode, expected, source);
    assert.equal(result.stdout, "", source);
    assert.equal(result.stderr, "", source);
  }
});

test("same-file comparisons release retained operands on errors and cancellation", async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  const lookup = fs.lookup.bind(fs);
  const forget = t.mock.method(fs, "forget");
  let retained = 0;
  for (const code of ["EACCES", "EIO"] as const) {
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
      if (new TextDecoder().decode(args[1]) === "refused") throw new FsError(code);
      const entry = await lookup(...args);
      retained++;
      return entry;
    });
    const context = { fs, cwd: "/", signal: new AbortController().signal };
    if (code === "EACCES") assert.equal(await evaluateFilePredicate(context, "-ef", "file", "refused"), false);
    else {
      await assert.rejects(evaluateFilePredicate(context, "-ef", "file", "refused"), { code });
      assert.equal(await evaluateFilePredicate(context, "-ef", "missing", "refused"), false);
    }
    assert.equal(forget.mock.callCount(), retained);
  }
  const controller = new AbortController();
  const reason = new FsError("ENOENT");
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
    if (new TextDecoder().decode(args[1]) === "cancel") { controller.abort(reason); throw reason; }
    const entry = await lookup(...args);
    retained++;
    return entry;
  });
  await assert.rejects(evaluateFilePredicate({ fs, cwd: "/", signal: controller.signal }, "-ef", "file", "cancel"), error => error === reason);
  assert.equal(forget.mock.callCount(), retained);
});
