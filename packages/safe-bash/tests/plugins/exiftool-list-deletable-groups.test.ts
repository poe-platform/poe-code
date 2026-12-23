import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool lists deletable groups directly and in command substitution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const direct = await shell.exec("exiftool -listd");
  assert.equal(direct.exitCode, 0, direct.stderr);
  assert.equal(direct.stderr, "");
  assert.ok(direct.stdout.startsWith("Deletable groups:\n"));
  assert.match(direct.stdout, /\bEXIF\b/);
  assert.match(direct.stdout, /\bXMP\b/);
  assert.doesNotMatch(direct.stdout, /\b(?:Adobe|JFIF|QuickTime)\b/);
  const substitution = await shell.exec('value=$(exiftool -listd); printf "%s\\n" "$value"');
  assert.deepEqual(substitution, direct);
});
