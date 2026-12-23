import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool lists formats directly and in command substitution without files", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  for (const flags of ["-listf", "-listf -l", "-listwf", "-listwf -l"]) {
    const direct = await shell.exec("exiftool " + flags);
    assert.equal(direct.exitCode, 0, direct.stderr);
    assert.equal(direct.stderr, "");
    assert.match(direct.stdout, /\bPNG\b/);
    assert.match(direct.stdout, /\bJPEG\b/);
    if (flags.startsWith("-listwf")) {
      assert.ok(direct.stdout.startsWith("Writable file extensions:\n"));
      assert.doesNotMatch(direct.stdout, /\b(?:BMP|DOCX|GIF|WEBP)\b/);
    }
    if (flags.endsWith(" -l")) assert.match(direct.stdout, /Portable Network Graphics/);
    const substitution = await shell.exec('value=$(exiftool ' + flags + '); printf "%s\\n" "$value"');
    assert.equal(substitution.exitCode, 0, substitution.stderr);
    assert.equal(substitution.stderr, "");
    assert.equal(substitution.stdout, direct.stdout);
  }
});
