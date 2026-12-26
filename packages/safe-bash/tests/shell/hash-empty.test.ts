import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const script of [
  "hash",
  "hash -r; hash",
  "hash -p /bin/tool tool; hash -r; hash",
  "hash -p /bin/tool tool; hash -d tool; hash",
  "hash --",
]) {
  test(`${script} reports an empty hash table`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    const result = await shell.exec(script);
    assert.equal(result.stdout, "hash: hash table empty\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const script of ["hash -l", "hash -r", "hash -rl", "hash -p /bin/tool tool; hash -r"]) {
  test(`${script} remains silent`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    const result = await shell.exec(script);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("hash retains populated table and reusable listing output", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const result = await shell.exec("hash -p /bin/tool tool; hash; hash -l; hash -t tool");
  assert.equal(result.stdout, "hits\tcommand\n   0\t/bin/tool\nbuiltin hash -p '/bin/tool' 'tool'\n/bin/tool\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const [script, status, error] of [
  ["hash -z", 2, "invalid option"],
  ["hash -p", 2, "option requires an argument"],
  ["hash -t", 1, "option requires arguments"],
  ["hash -t missing", 1, "not found"],
  ["hash -d missing", 1, "not found"],
  ["set +h; hash", 1, "hashing disabled"],
] as const) {
  test(`${script} does not report an empty table on error`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    const result = await shell.exec(script);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(error), result.stderr);
    assert.equal(result.exitCode, status);
  });
}
