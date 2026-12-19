import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

for (const depth of [1, 16]) for (const name of ["missing.json", "manifest.json"]) {
  test(`globstar skips confirmed literal misses at depth ${depth}: ${name}`, async context => {
    const cwd = "/d".repeat(depth);
    const { shell, fs } = setup({ cwd });
    for (let index = 0; index < 8; index++) await mkdirFusePath(fs, `${cwd}/p${index}`, { recursive: true });
    await writeFuseFile(fs, `${cwd}/p1/manifest.json`, new Uint8Array());
    let tail = 0;
    const lookup = fs.lookup;
    context.mock.method(fs, "lookup", (...args: Parameters<typeof lookup>) => { tail++; return lookup(...args); });
    const release = fs.releasedir;
    const releasedir = context.mock.method(fs, "releasedir", (...args: Parameters<typeof release>) => { tail = 0; return release(...args); });
    const opendir = context.mock.method(fs, "opendir");
    const readdir = context.mock.method(fs, "readdir");
    try {
      const result = await shell.exec(`shopt -s globstar nullglob; args **/${name}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), name === "missing.json" ? [] : ["p1/manifest.json"]);
      assert.equal(opendir.mock.callCount(), 9);
      assert.equal(readdir.mock.callCount(), 9);
      assert.equal(releasedir.mock.callCount(), 9);
      assert.equal(tail, name === "missing.json" ? 0 : depth + 2, "only existing literal paths should be probed after traversal");
    } finally { await shell.dispose(); }
  });
}

test("globstar literal pruning preserves dotfiles, symlinks and special components", async () => {
  const { shell, fs } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/a/deep", { recursive: true });
  for (const file of [".hidden", "a/.hidden", "a/manifest.json", "a/deep/manifest.json", "a/star*"]) {
    await writeFuseFile(fs, `/work/${file}`, new Uint8Array());
  }
  await symlinkFusePath(fs, "a", "/work/alias");
  await symlinkFusePath(fs, "deep", "/work/a/link");
  await symlinkFusePath(fs, "absent", "/work/a/broken");
  const cases: readonly [string, string[]][] = [
    ["**/.hidden", [".hidden", "a/.hidden"]],
    ["**/broken", ["a/broken"]],
    ["**/broken/", []],
    ["./**/manifest.json", ["./a/deep/manifest.json", "./a/link/manifest.json", "./a/manifest.json", "./alias/manifest.json"]],
    ["**/.", [".", "a/.", "a/deep/."]],
    ["**/../a/manifest.json", ["a/../a/manifest.json"]],
    ["**/star\\*", ["a/star*"]],
    ["**/deep/manifest.json", ["a/deep/manifest.json"]],
    ["**/deep/**/manifest.json", ["a/deep/manifest.json"]],
  ];
  try {
    for (const [pattern, expected] of cases) {
      const result = await shell.exec(`shopt -s globstar nullglob; args ${pattern}`);
      assert.equal(result.exitCode, 0, pattern);
      assert.equal(result.stderr, "", pattern);
      assert.deepEqual(JSON.parse(result.stdout), expected, pattern);
    }
  } finally { await shell.dispose(); }
});

for (const method of ["opendir", "readdir"] as const) test(`globstar retains literal fallback after denied ${method}`, async context => {
  const { shell, fs } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work", { recursive: true });
  await writeFuseFile(fs, "/work/manifest.json", new Uint8Array());
  context.mock.method(fs, method, () => { throw new FsError("EACCES", { syscall: method }); });
  try {
    const result = await shell.exec("shopt -s globstar nullglob; args **/manifest.json **/missing.json");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["manifest.json"]);
  } finally { await shell.dispose(); }
});
