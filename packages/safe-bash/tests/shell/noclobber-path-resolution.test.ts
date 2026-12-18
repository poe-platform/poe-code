import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";

for (const depth of [0, 32, 64]) {
  test(`noclobber creates new outputs with one path walk at depth ${depth}`, async t => {
    const fs = createMemoryFuseFileSystem();
    let directory = "";
    for (let i = 0; i < depth; i++) await mkdirFusePath(fs, directory += "/d");
    const shell = new Shell({ fs, cwd: "/" });
    t.after(() => shell.dispose());
    const lookup = t.mock.method(fs, "lookup");
    const counts: number[] = [];
    for (const [options, prefix] of [["", "ordinary"], ["set -C;", "exclusive"]]) {
      lookup.mock.resetCalls();
      const result = await shell.exec(`${options} for i in {1..4}; do : >${directory}/${prefix}$i || exit 1; done`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      counts.push(lookup.mock.callCount());
    }
    assert.equal(counts[1], counts[0], "noclobber must not repeat the ancestor walk");
    assert.equal(counts[1], 4 * (depth + 1));
    assert.deepEqual(await readFuseFile(fs, `${directory}/exclusive4`), new Uint8Array());
  });
}

test("noclobber preserves a file created during exclusive acquisition", async t => {
  const backing = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode("created concurrently");
  const fs = { ...backing, async create(...args: Parameters<NonNullable<typeof backing.create>>) {
    await writeFuseFile(backing, "/output", bytes);
    return backing.create!(...args);
  } };
  const shell = new Shell({ fs });
  t.after(() => shell.dispose());
  const result = await shell.exec("set -C; : >/output");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr],
    [1, "", "shell: line 1: /output: cannot overwrite existing file\n"]);
  assert.deepEqual(await readFuseFile(backing, "/output"), bytes);
});

test("noclobber preserves dangling symlinks without creating their targets", async t => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, "/missing", "/link");
  const shell = new Shell({ fs });
  t.after(() => shell.dispose());
  const result = await shell.exec("set -C; : >/link");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr],
    [1, "", "shell: line 1: /link: cannot overwrite existing file\n"]);
  assert.equal(await readlinkFusePath(fs, "/link"), "/missing");
  await assert.rejects(statFusePath(fs, "/missing"), { code: "ENOENT" });
});
