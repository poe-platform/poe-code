import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/index.js";
import { chmodCommands } from "../../src/commands/chmod/index.js";

test("public Shell chmod preserves target and reference filename bytes", async t => {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, mode, options) => memory.mkdir!(parent, key(name), mode, options),
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs, cwd: "/work" }).use(chmodCommands());
  t.after(async () => { await shell.dispose(); await memory.destroy(); });
  for (const [name, operand] of [
    [Buffer.from([120, 255]), "$'x\\xff'"],
    [Buffer.from([45, 120, 254]), "$'-x\\xfe'"],
    [Buffer.from("ascii"), "ascii"],
    [Buffer.from("xé"), "'xé'"],
  ] as const) {
    const target = new BytePath(Buffer.concat([Buffer.from("/work/"), name]));
    const neighbor = `/work/${name.toString()}`;
    const raw = name.includes(255) || name.includes(254);
    if (raw) await writeFuseFile(fs, neighbor, Buffer.from("neighbor"), { mode: 0o600 });
    await writeFuseFile(fs, target, Buffer.from("target"), { mode: 0o640 });
    await writeFuseFile(fs, "/work/copy", Buffer.from("copy"), { mode: 0o600 });
    for (const command of [
      `chmod 751 -- ${operand}`,
      `name=${operand}; chmod --reference "$name" copy`,
      `chmod --ref=${operand} copy`,
    ]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal((await statFusePath(fs, target)).mode! & 0o7777, 0o751);
    }
    assert.equal((await statFusePath(fs, "/work/copy")).mode! & 0o7777, 0o751);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, target)), "target");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/copy")), "copy");
    if (raw) {
      assert.equal((await statFusePath(fs, neighbor)).mode! & 0o7777, 0o600);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, neighbor)), "neighbor");
    }
  }
});
