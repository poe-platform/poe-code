import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { basencCommands } from "../../src/commands/basenc/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled Base58 preserves leading zeros through pipelines and redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(basencCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", Uint8Array.of(0, 1));
  const encoded = await shell.exec("basenc --base58 -w0 /input");
  assert.deepEqual([encoded.exitCode, encoded.stdout, encoded.stderr], [0, "12", ""]);
  const roundtrip = await shell.exec("basenc --base58 /input | basenc --base58 -d > /decoded");
  assert.deepEqual([roundtrip.exitCode, roundtrip.stdout, roundtrip.stderr], [0, "", ""]);
  assert.deepEqual(await readFuseFile(fs, "/decoded"), Uint8Array.of(0, 1));
  const invalid = await shell.exec("basenc --base58 -d > /decoded", { stdin: "120" });
  assert.deepEqual([invalid.exitCode, invalid.stdout, invalid.stderr], [1, "", "basenc: invalid input\n"]);
  assert.deepEqual(await readFuseFile(fs, "/decoded"), new Uint8Array());
  const help = await shell.exec("basenc --base58 --help");
  assert.equal(help.exitCode, 0);
  assert.ok(help.stdout.includes("--base58"));
});
