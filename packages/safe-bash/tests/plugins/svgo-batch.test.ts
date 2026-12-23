import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { svgoCommands } from "../../src/commands/svgo/index.js";

test("published svgo supports multiple files and recursive excluded folder output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(svgoCommands());
  t.after(() => shell.dispose());
  const source = '<svg><!-- remove --><text>Hello</text></svg>';
  const expected = '<svg><text>Hello</text></svg>';
  await mkdirFusePath(fs, "/assets/sub", { recursive: true });
  for (const path of ["a.svg", "b.svg", "assets/sub/keep.svg", "assets/sub/skip.svg"])
    await writeFuseFile(fs, `/${path}`, new TextEncoder().encode(source));
  const batch = await shell.exec("svgo --quiet a.svg b.svg -o output/");
  assert.equal(batch.exitCode, 0, batch.stderr);
  assert.equal(batch.stdout, "");
  assert.equal(batch.stderr, "");
  const folder = await shell.exec("svgo --quiet -f assets -r --exclude '^skip' -o output");
  assert.equal(folder.exitCode, 0, folder.stderr);
  assert.equal(folder.stdout, "");
  assert.equal(folder.stderr, "");
  for (const path of ["a.svg", "b.svg", "sub/keep.svg"])
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/output/${path}`)), expected);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.svg")), source);
  await assert.rejects(statFusePath(fs, "/output/sub/skip.svg"), { code: "ENOENT" });
  const report = await shell.exec("svgo -f assets -r --exclude '^skip' -o output > progress.txt");
  assert.deepEqual([report.exitCode, report.stdout, report.stderr], [0, "", ""]);
  const progress = new TextDecoder().decode(await readFuseFile(fs, "/progress.txt"));
  assert.ok(progress.startsWith("Processing directory 'assets':\n\n\nkeep.svg:\n"), progress);
  const missing = await shell.exec("svgo missing.svg");
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /ENOENT/u);
});
