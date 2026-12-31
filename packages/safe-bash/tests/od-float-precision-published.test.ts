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

for (const endian of ["little", "big"]) {
  test(`bundled od rounds ${endian} float32 halfway values to even`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(odCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const bytes = Buffer.from("4a750c49ca750c49", "hex");
    if (endian === "little") bytes.swap32();
    const original = bytes.slice();
    const pieces = [bytes.subarray(0, 3), bytes.subarray(3, 6), bytes.subarray(6)];
    for (const [index, piece] of pieces.entries()) await writeFuseFile(fs, `/${index}`, piece);
    const files = await shell.exec(`od -An -tf4 --endian=${endian} /0 /1 /2`);
    const stdin = await shell.exec(`od -An -tfF --endian=${endian}`, { stdin: bytes });
    for (const result of [files, stdin]) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "       4014866.2      -4014866.2\n");
    }
    assert.deepEqual(bytes, original);
    for (const [index, piece] of pieces.entries()) assert.deepEqual(await readFuseFile(fs, `/${index}`), new Uint8Array(piece));
  });
}
