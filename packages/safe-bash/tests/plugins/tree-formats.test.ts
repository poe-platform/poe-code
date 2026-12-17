import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { treeCommands } from "../../src/commands/tree/index.js";

test("published tree supports path-list pipelines, XML files, HTML pages and display flags", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(treeCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/sub", { recursive: true });
  await writeFuseFile(fs, "/work/sub/note.txt", new Uint8Array());
  const listed = await shell.exec("printf 'src/a.ts\\nsrc/b.ts\\n' | tree --fromfile -Ji --noreport");
  assert.deepEqual([listed.exitCode, listed.stderr], [0, ""]);
  assert.deepEqual(JSON.parse(listed.stdout)[0].contents[0].contents, [
    { type: "file", name: "a.ts" }, { type: "file", name: "b.ts" },
  ]);
  const xml = await shell.exec("tree -Xi --noreport -o /tree.xml /work");
  assert.deepEqual([xml.exitCode, xml.stdout, xml.stderr], [0, "", ""]);
  assert.match(Buffer.from(await readFuseFile(fs, "/tree.xml")).toString(), /<file name="note.txt"><\/file>/);
  const html = await shell.exec("tree -H https://example.test -T Inventory -RL1 --noreport /work");
  assert.deepEqual([html.exitCode, html.stderr], [0, ""]);
  assert.match(html.stdout, /href="https:\/\/example.test\/work\/sub\/00Tree.html"/);
  assert.match(Buffer.from(await readFuseFile(fs, "/work/sub/00Tree.html")).toString(), /note.txt/);
  const text = await shell.exec('printf "%s\\n" "$(tree -QF -L1 --noreport /work)"');
  assert.deepEqual([text.exitCode, text.stdout, text.stderr], [0, '"/work"/\n`-- "sub"/\n', ""]);
});
