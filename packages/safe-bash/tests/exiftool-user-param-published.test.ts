import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-user-param.json" with { type: "json" };

test("bundled ExifTool interpolates literal user parameters through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  const result = await shell.exec("exiftool -userParam Name=Hello -userParam Flag -p '$Name $Flag $FileName' image.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Hello 1 image.jpg\n");
  assert.equal(result.stderr, "");
  for (const [name, hex] of Object.entries(fixture.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
});
