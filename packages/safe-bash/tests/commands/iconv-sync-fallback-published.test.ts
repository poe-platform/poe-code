import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncIconv, iconvCommands } from "../../src/commands/iconv/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published iconv declines discarded input before synchronous output writes", () => {
  let writes = 0;
  const output = evalSyncIconv(Uint8Array.of(65, 255, 66), ["-c", "-f", "UTF-8", "-t", "UTF-8", "-o", "/result"], undefined, () => {
    writes++;
    return true;
  });
  assert.equal(writes, 0);
  assert.equal(output, undefined);
});

test("bundled iconv preserves discarded-input status and incomplete-tail diagnostics", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(iconvCommands());
  t.after(() => shell.dispose());
  const discarded = await shell.exec("iconv -c -f UTF-8 -t UTF-8", { stdin: Uint8Array.of(65, 255, 66) });
  assert.equal(discarded.exitCode, 1);
  assert.equal(discarded.stdout, "AB");
  assert.equal(discarded.stderr, "");
  const incomplete = await shell.exec("iconv -f UTF-8 -t UTF-8//IGNORE", { stdin: Uint8Array.of(65, 195) });
  assert.equal(incomplete.exitCode, 1);
  assert.equal(incomplete.stdout, "A");
  assert.equal(incomplete.stderr, "iconv: incomplete character or shift sequence at end of buffer\n");
});
