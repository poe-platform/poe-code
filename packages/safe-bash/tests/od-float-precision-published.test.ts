import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { odCommands } from "../src/commands/od/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled od preserves GNU float precision across file boundaries and stdin", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(odCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const bytes = Buffer.from("00000000000000010000000000000081", "hex");
  const pieces = [bytes.subarray(0, 3), bytes.subarray(3, 11), bytes.subarray(11)];
  for (const [index, piece] of pieces.entries()) await writeFuseFile(fs, `/${index}`, piece);
  const files = await shell.exec("od -Ax -tfDx8z --endian=little /0 /1 /2");
  assert.equal(files.exitCode, 0, files.stderr);
  assert.equal(files.stderr, "");
  assert.equal(files.stdout,
    "000000  7.2911220195563975e-304 -7.2911220195563975e-304\n" +
    "               0100000000000000         8100000000000000  >................<\n000010\n");
  const stdin = await shell.exec("od -An -tf8 --endian=little", { stdin: bytes });
  assert.equal(stdin.exitCode, 0, stdin.stderr);
  assert.equal(stdin.stderr, "");
  assert.equal(stdin.stdout, "  7.2911220195563975e-304 -7.2911220195563975e-304\n");
  for (const [index, piece] of pieces.entries()) assert.deepEqual(await readFuseFile(fs, `/${index}`), new Uint8Array(piece));
});
