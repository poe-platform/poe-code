import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs";
import type { CommandContext, CommandDefinition } from "safe-bash-contracts/command";
import { executeWithFiles, executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const context: Omit<CommandContext, "fs"> = {
  command: "fixture", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
  stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
};

it("volume fixtures preserve BOM names, bytes and seeded metadata across FUSE execution", async () => {
  const volume = Volume.fromJSON({ "/\ufeffinput": "BOM", "/input": "plain" });
  volume.chmodSync("/\ufeffinput", 0o640);
  volume.utimesSync("/\ufeffinput", 1700000000, 1700000001);
  const writes: string[] = [];
  const command: CommandDefinition = { name: "fixture", async execute({ fs }) {
    const stat = await statFusePath(fs, "/\ufeffinput");
    assert.notEqual(stat.mode, undefined);
    assert.equal(stat.mode! & 0o7777, 0o640);
    assert.equal(stat.mtimeNs, 1700000001000000000n);
    await writeFuseFile(fs, "/\ufeffoutput", await readFuseFile(fs, "/\ufeffinput"));
    return { exitCode: 0 };
  } };
  assert.equal((await executeWithVolume(command, context, volume, memory => observeFiles(memory, {
    create(path) { writes.push(path); }
  }))).exitCode, 0);
  assert.equal(volume.readFileSync("/\ufeffinput", "utf8"), "BOM");
  assert.equal(volume.readFileSync("/input", "utf8"), "plain");
  assert.equal(volume.readFileSync("/\ufeffoutput", "utf8"), "BOM");
  assert.deepEqual(writes, ["/\ufeffoutput"]);
});

it("map fixtures preserve BOM path components when collecting output", async () => {
  const bytes = Uint8Array.of(0, 255, 1);
  const files = new Map([["/\ufeffdir/\ufeffinput", bytes]]);
  const command: CommandDefinition = { name: "fixture", async execute({ fs }) {
    await writeFuseFile(fs, "/\ufeffdir/\ufeffoutput", await readFuseFile(fs, "/\ufeffdir/\ufeffinput"));
    return { exitCode: 0 };
  } };
  assert.equal((await executeWithFiles(command, context, files)).exitCode, 0);
  assert.deepEqual(files, new Map([["/\ufeffdir/\ufeffinput", bytes], ["/\ufeffdir/\ufeffoutput", bytes]]));
});
