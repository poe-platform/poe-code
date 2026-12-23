import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";

test("bundled ExifTool reads Photoshop global lighting", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  // JPEG APP13 with unsigned 32-bit GlobalAngle (0x040d) and GlobalAltitude (0x0419).
  const input = Buffer.from("ffd8ffed003050686f746f73686f7020332e30003842494d040d0000000000040000002d3842494d04190000000000040000001effd9", "hex");
  await writeFuseFile(fs, "/input.jpg", input);
  const result = await shell.exec("exiftool -j -GlobalAngle -GlobalAltitude input.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.jpg", GlobalAngle: 45, GlobalAltitude: 30 }]);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.jpg")), input);
});
