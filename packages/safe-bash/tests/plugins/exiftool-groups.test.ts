import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled ExifTool lists group families without image operands, including in substitutions", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('exiftool -listg; value=$(exiftool -listg1); printf "%s\\n" "$value"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const [zero, one] = result.stdout.split("Groups in family 1:\n");
  assert.ok(zero!.startsWith("Groups in family 0:\n"));
  assert.ok(zero!.split(/\s+/).includes("EXIF"));
  assert.ok(one!.split(/\s+/).includes("IFD0"));
  assert.ok(!zero!.split(/\s+/).includes("IFD0"));
});
