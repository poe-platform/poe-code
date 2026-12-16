import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { nlCommands } from "../../src/commands/nl/index.js";

test("bundled nl uses command-local locale for BRE selection", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LANG: "C.UTF-8" } }).use(nlCommands());
  try {
    for (const [locale, expected] of [["C.UTF-8", "1|é\n2|A\n"], ["C", "  é\n1|A\n"]]) {
      const result = await shell.exec(`LC_ALL=${locale} nl -w1 -s'|' -b 'p^.$'`, { stdin: "é\nA\n" });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
      assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(expected));
    }
  } finally { await shell.dispose(); }
});
