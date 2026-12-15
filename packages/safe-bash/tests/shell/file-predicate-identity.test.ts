import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evaluateFilePredicate } from "../../src/commands/file-predicates.js";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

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
      await assert.rejects(evaluateFilePredicate(context, "-ef", "missing", "refused"), { code });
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
