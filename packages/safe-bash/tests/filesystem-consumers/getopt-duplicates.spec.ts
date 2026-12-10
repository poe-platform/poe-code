import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { getoptCommands } from "safe-bash-command-getopt";

for (const [options, expected] of [
  ["-o a:a -- -a x", " -a 'x' --"],
  ["-o aa: -- -a x", " -a -- 'x'"],
  ["-o '' -l 'x:,x' -- --x one", " --x 'one' --"],
  ["-o '' -l 'x,x:' -- --x one", " --x -- 'one'"],
] as const) {
  test(`getopt uses the first duplicate definition directly and in command substitution: ${options}`, async () => {
    const source: string = "../../src/index.js";
    const { Shell, standardCommands } = await import(source);
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(standardCommands()).use(getoptCommands());
    try {
      for (const [script, stdout] of [
        [`getopt ${options}`, expected + "\n"],
        [`v=$(getopt ${options}); printf '%s' "$v"`, expected],
      ]) {
        const result = await shell.exec(script);
        assert.equal(result.exitCode, 0, script);
        assert.equal(result.stderr, "", script);
        assert.equal(result.stdout, stdout, script);
      }
    } finally {
      await shell.dispose();
    }
  });
}

