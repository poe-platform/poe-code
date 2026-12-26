import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/index.js";
import { mktempCommands } from "../../src/commands/mktemp/index.js";

// GNU coreutils 9.10 reference patterns; randomness is checked by shape, not value.
for (const [name, operand] of [
  [Buffer.from([120, 255]), "$'x\\xff'"],
  [Buffer.from([120, 254]), "$'x\\xfe'"],
  [Buffer.from("ascii"), "ascii"],
  [Buffer.from("xé"), "'xé'"],
] as const) test(`public Shell mktemp preserves ${name.toString("hex")} pathname bytes`, async t => {
  const memory = createMemoryFuseFileSystem();
  const key = (bytes: Uint8Array) => Buffer.from(Buffer.from(bytes).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, bytes, options) => memory.lookup(parent, key(bytes), options),
    create: (parent, bytes, options) => memory.create!(parent, key(bytes), options),
    mkdir: (parent, bytes, mode, options) => memory.mkdir!(parent, key(bytes), mode, options),
    async readdir(...args) {
      const page = await memory.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  delete fs.readdirChild;
  delete fs.scanTree;
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, new BytePath(Buffer.concat([Buffer.from("/work/"), name])));
  await mkdirFusePath(fs, "/work/x�");
  await writeFuseFile(fs, "/work/sentinel", Buffer.from("unchanged"));
  const shell = new Shell({ fs, cwd: "/work" }).use(mktempCommands());
  t.after(async () => { await shell.dispose(); await memory.destroy(); });
  for (const [command, prefix, suffix, directory] of [
    [`mktemp ${operand}.XXXX`, Buffer.concat([name, Buffer.from(".")]), Buffer.alloc(0), false],
    [`mktemp -d ${operand}.XXXX`, Buffer.concat([name, Buffer.from(".")]), Buffer.alloc(0), true],
    [`mktemp -p ${operand} item.XXXX`, Buffer.concat([name, Buffer.from("/item.")]), Buffer.alloc(0), false],
    [`mktemp --suffix=${operand} item.XXXX`, Buffer.from("item."), name, false],
    [`TMPDIR=${operand} mktemp --tmpdir item.XXXX`, Buffer.concat([name, Buffer.from("/item.")]), Buffer.alloc(0), false],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = Buffer.from(result.stdoutBytes);
    assert.equal(output.at(-1), 10);
    const generated = output.subarray(0, -1);
    assert.deepEqual(generated.subarray(0, prefix.length), prefix);
    assert.deepEqual(generated.subarray(prefix.length + 4), suffix);
    assert.match(generated.subarray(prefix.length, prefix.length + 4).toString(), /^[a-zA-Z0-9]{4}$/);
    const path = new BytePath(Buffer.concat([Buffer.from("/work/"), generated]));
    const stat = await statFusePath(fs, path);
    assert.equal(stat.type, directory ? "directory" : "file");
    assert.equal(stat.mode! & 0o777, directory ? 0o700 : 0o600);
    if (!directory) assert.equal((await readFuseFile(fs, path)).length, 0);
  }
  assert.deepEqual(await readFuseDirectory(fs, "/work/x�"), []);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/sentinel")), "unchanged");
});
