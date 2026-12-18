import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool suppresses composite tags directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  await writeFuseFile(fs, "/a.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const command of [
    "exiftool -e -s3 -ImageSize a.png",
    'value=$(exiftool --composite -s3 -ImageSize a.png); exiftool -p "[$value]" a.png',
  ]) {
    const result = await shell.exec(command);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout: command.startsWith("value=") ? "[]\n" : "", stderr: "" });
  }
  const dimensions = await shell.exec("exiftool -e -s3 -ImageWidth -ImageHeight a.png");
  assert.deepEqual({ exitCode: dimensions.exitCode, stdout: dimensions.stdout, stderr: dimensions.stderr }, { exitCode: 0, stdout: "1\n1\n", stderr: "" });
  const missing = await shell.exec("exiftool --composite -f -s3 -ImageSize a.png");
  assert.deepEqual({ exitCode: missing.exitCode, stdout: missing.stdout, stderr: missing.stderr }, { exitCode: 0, stdout: "-\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/a.png"), png);
});
