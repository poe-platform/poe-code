import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { standardCommands } from "../src/commands/index.js";
import { grepCommands } from "../src/commands/grep/index.js";
import { readExtension } from "../src/shell/extensions/read/index.js";

// Expected bytes recorded with GNU grep and Bash; both readers share a file offset.
const cases = [
  ["max-one", "alpha\nbeta\ngamma\n", "{ grep -am1 alpha; printf \"<%s>\" \"$?\"; cat; } < input", "alpha\n<0>beta\ngamma\n"],
  ["context", "alpha\nbeta\ngamma\n", "{ grep -am1 -A1 alpha; cat; } < input", "alpha\nbeta\nbeta\ngamma\n"],
  ["prior-offset", "alpha\nbeta\ngamma\n", "{ IFS= read -r v; grep -am1 beta; cat; } < input", "beta\ngamma\n"],
  ["inverted", "alpha\nbeta\ngamma\n", "{ grep -avm1 alpha; cat; } < input", "beta\ngamma\n"],
  ["count", "alpha\nbeta\ngamma\n", "{ grep -acm1 alpha; cat; } < input", "1\nbeta\ngamma\n"],
  ["only-matching", "alpha alpha\nbeta\n", "{ grep -aom1 alpha; cat; } < input", "alpha\nalpha\nbeta\n"],
  ["nul-records", "a\u0000b\u0000c\u0000", "{ grep -azm1 a; cat; } < input", "a\u0000b\u0000c\u0000"],
  ["duplicated", "alpha\nbeta\ngamma\n", "exec 3<input; exec 4<&3; grep -am1 alpha <&3; cat <&4; exec 3<&-; exec 4<&-", "alpha\nbeta\ngamma\n"],
  ["zero-control", "alpha\nbeta\ngamma\n", "{ grep -am0 alpha; printf \"<%s>\" \"$?\"; cat; } < input", "<1>alpha\nbeta\ngamma\n"],
  ["no-match-control", "alpha\nbeta\ngamma\n", "{ grep -am1 absent; printf \"<%s>\" \"$?\"; cat; } < input", "<1>"],
  ["unlimited-control", "alpha\nbeta\ngamma\n", "{ grep -a .; cat; } < input", "alpha\nbeta\ngamma\n"],
  ["named-file-control", "alpha\nbeta\ngamma\n", "grep -am1 alpha input; cat < input", "alpha\nalpha\nbeta\ngamma\n"],
  ["reopen-control", "alpha\nbeta\ngamma\n", "exec 3<input; exec 4<input; grep -am1 alpha <&3; cat <&4; exec 3<&-; exec 4<&-", "alpha\nalpha\nbeta\ngamma\n"],
  ["repeated stdin operands", "alpha\nbeta\ngamma\n", "{ grep -ahm1 . - -; cat; } < input", "alpha\nbeta\ngamma\n"],
  ["UTF-8 offsets", "éé\nβ\n尾\n", "{ grep -am1 β; cat; } < input", "β\n尾\n"],
  ["unterminated record", "alpha\nbeta", "{ grep -am1 beta; cat; } < input", "beta\n"],
  ["context past EOF", "alpha\nbeta\n", "{ grep -am1 -A9 alpha; cat; } < input", "alpha\nbeta\nbeta\n"],
] as const;

for (const mode of ["exec", "session"]) {
  for (const [name, input, script, expected] of cases) test(`grep shared stdin ${mode}: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode(input);
    await writeFuseFile(fs, "/input", bytes);
    const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" }, extensions: [readExtension()] })
      .use(standardCommands()).use(grepCommands({ replace: true }));
    const session = mode === "session" ? shell.createSession() : undefined;
    try {
      const result = await (session ?? shell).exec(script, { signal: AbortSignal.timeout(5000) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(expected));
      assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
    } finally {
      await session?.dispose();
      await shell.dispose();
      await fs.destroy();
    }
  });
}
