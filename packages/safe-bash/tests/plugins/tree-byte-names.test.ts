import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { treeCommands } from "../../src/commands/tree/index.js";

test("published tree preserves byte names and filesystem boundaries through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/raw", { recursive: true });
  await writeFuseFile(fs, "/work/raw/child", new Uint8Array());
  const lookup = fs.lookup.bind(fs), readdir = fs.readdir.bind(fs), getattr = fs.getattr.bind(fs);
  const raw = new TextEncoder().encode("raw");
  const directory = await lookup((await lookup(fs.root, new TextEncoder().encode("work"))).ino, raw);
  fs.lookup = async (parent, name, options) => {
    const entry = await lookup(parent, name.length === 1 && name[0] === 255 ? raw : name, options);
    return { ...entry, attr: { ...entry.attr, dev: entry.ino === directory.ino ? 2n : 1n } };
  };
  fs.getattr = async (...args) => ({ ...await getattr(...args), dev: args[0] === directory.ino ? 2n : 1n });
  fs.readdir = async (...args) => {
    const page = await readdir(...args);
    return { ...page, entries: page.entries.map(entry => ({ ...entry, name: new TextDecoder().decode(entry.name) === "raw" ? Uint8Array.of(255) : entry.name })) };
  };
  const shell = new Shell({ fs, cwd: "/" }).use(treeCommands());
  t.after(() => shell.dispose());
  const escaped = await shell.exec("tree -Q --noreport /work");
  assert.deepEqual([escaped.exitCode, escaped.stdout, escaped.stderr], [0, '"/work"\n`-- "\\377"\n    `-- "child"\n', ""]);
  const bounded = await shell.exec("tree -xi --noreport /work");
  assert.deepEqual([bounded.exitCode, bounded.stdout, bounded.stderr], [0, "/work\n\\377\n", ""]);
  const literal = await shell.exec("tree -Nxi --noreport -o /names /work");
  assert.deepEqual([literal.exitCode, literal.stdout, literal.stderr], [0, "", ""]);
  assert.deepEqual(await readFuseFile(fs, "/names"), Uint8Array.from([...new TextEncoder().encode("/work\n"), 255, 10]));
});
