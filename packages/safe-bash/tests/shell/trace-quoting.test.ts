import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";

import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("xtrace quotes a long argument without materializing its characters", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" });
  t.after(() => shell.dispose());
  const value = " " + "a".repeat(10_000);
  const every = Array.prototype.every;
  let materialized = 0;
  Object.defineProperty(Array.prototype, "every", { value: function (this: unknown[], ...args: Parameters<typeof every>) {
    if (this.length === value.length && this[0] === " ") materialized++;
    return every.apply(this, args);
  } });
  try {
    const result = await shell.exec('exec 2>/trace; set -x; : "$value"', { state: { cwd: "/", variables: { value } } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/trace"), new TextEncoder().encode(`+ : '${value}'\n`));
  } finally {
    Array.prototype.every = every;
  }
  assert.equal(materialized, 0, "quoting must not materialize the argument as a character array");
});

test("xtrace preserves argument quoting bytes", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" });
  t.after(() => shell.dispose());
  for (const [value, quoted] of [
    ["", "''"],
    ["abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_@%+=:,./-", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_@%+=:,./-"],
    ["café😀", "'café😀'"],
    ["a'b'c", "'a'\\''b'\\''c'"],
    ["a b", "'a b'"],
    ["word ", "'word '"],
    ["a\tb\nc", "'a\tb\nc'"],
    ['a"b$c\\d', '\'a"b$c\\d\''],
  ] as const) {
    const result = await shell.exec('set -x; : "$value"', { state: { cwd: "/", variables: { value } } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `+ : ${quoted}\n`);
  }
});
