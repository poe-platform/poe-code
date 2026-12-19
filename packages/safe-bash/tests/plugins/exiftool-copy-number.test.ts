import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool accepts colon copy widths and preserves existing copies", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  const prior = new TextEncoder().encode("existing copy");
  await writeFuseFile(fs, "/Rose.PNG", png);
  await mkdirFusePath(fs, "/out");
  const first = await shell.exec("exiftool -o out/R%:3c.png Rose.PNG");
  assert.deepEqual({ exitCode: first.exitCode, stderr: first.stderr }, { exitCode: 0, stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/out/R000.png"), png);
  await writeFuseFile(fs, "/out/R001.png", prior);
  const next = await shell.exec("exiftool -o out/R%:3c.png Rose.PNG");
  assert.deepEqual({ exitCode: next.exitCode, stderr: next.stderr }, { exitCode: 0, stderr: "" });
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["R000.png", "R001.png", "R002.png"]);
  for (const file of ["/Rose.PNG", "/out/R000.png", "/out/R002.png"]) assert.deepEqual(await readFuseFile(fs, file), png);
  assert.deepEqual(await readFuseFile(fs, "/out/R001.png"), prior);
});
