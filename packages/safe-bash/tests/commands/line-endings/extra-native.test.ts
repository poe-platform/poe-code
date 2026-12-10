import { mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { lineEndingCommands } from "../../../src/commands/line-endings/index.js";
import { extraNativeCases } from "./extra-fixtures.js";

for (const fixture of extraNativeCases) test(`extra native ${fixture.command}: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixture.files)) { await writeFuseFile(fs, `/${name}`, Buffer.from(hex, "hex")); await setattrFusePath(fs, `/${name}`, {mode:0o644}); }
  if ("directories" in fixture) for (const name of fixture.directories) await mkdirFusePath(fs, `/${name}`);
  if ("links" in fixture) for (const [name, target] of Object.entries(fixture.links)) await symlinkFusePath(fs, target, `/${name}`);
  const shell = new Shell({ fs: fs, env: { LC_ALL: "C.UTF-8" } }).use(lineEndingCommands());
  try {
    const result = await shell.exec(`${fixture.command} ${fixture.args.map(argument => `'${argument}'`).join(" ")}`);
    assert.deepEqual({ status: result.exitCode, stdoutHex: Buffer.from(result.stdoutBytes).toString("hex"), stderrHex: Buffer.from(result.stderrBytes).toString("hex") }, {
      status: fixture.status, stdoutHex: fixture.stdoutHex, stderrHex: fixture.stderrHex,
    });
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()).sort(), Object.keys(fixture.after).sort());
    for (const [name, expected] of Object.entries(fixture.after)) {
      assert.equal((await statFusePath(fs, `/${name}`, {followFinal:false})).type, expected.type);
      if ("hex" in expected) assert.equal(Buffer.from(await readFuseFile(fs, `/${name}`)).toString("hex"), expected.hex);
    }
  } finally { await shell.dispose(); }
});
