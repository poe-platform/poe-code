import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, linkFusePath, symlinkFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { agentCommands } from "../src/plugins/index.js";
import { cmpCommands } from "../src/commands/cmp/index.js";

// GNU cmp 3.10 / Bash, LC_ALL=C, left = "abcdef\n": both minimized
// scripts print "abcdef\n", exit 0, and have empty stderr.
const cases = [
  ["bounded", "{ cmp -s -n 1 left -; cat; } <left", "abcdef\n"],
  ["unbounded", "{ cmp -s left -; cat; } <left", "abcdef\n"],
  ["skip", "{ cmp -s -n1 -i2 left -; printf '<%s>' \"$?\"; cat; } <left", "<0>cdef\n"],
  ["prior offset", "{ head -c2 >/dev/null; cmp -s -n1 -i1:3 - left; printf '<%s>' \"$?\"; cat; } <left", "<0>def\n"],
  ["prior offset reversed", "{ head -c2 >/dev/null; cmp -s -n1 -i3:1 left -; printf '<%s>' \"$?\"; cat; } <left", "<0>def\n"],
  ["zero count", "{ cmp -s -n0 -i2 left -; printf '<%s>' \"$?\"; cat; } <left", "<0>cdef\n"],
  ["separate file", "{ cmp -s -n1 other -; printf '<%s>' \"$?\"; cat; } <left", "<0>bcdef\n"],
  ["unaligned", "{ cmp -s -n1 -i0:1 left -; printf '<%s>' \"$?\"; cat; } <left", "<1>cdef\n"],
] as const;

for (const optIn of [false, true]) {
  for (const [name, script, expected] of [
    ...cases,
    ...["left", "hard", "sym"].flatMap(path => [false, true].flatMap(stdinFirst => {
      const operands = stdinFirst ? `- ${path}` : `${path} -`;
      return [
        [`${path}, first=${stdinFirst}`, `{ cmp -s -n1 ${operands}; printf '<%s>' "$?"; cat; } <left`, "<0>abcdef\n"],
        [`duplicated ${path}, first=${stdinFirst}`, `exec 3<left; exec 4<&3; cmp -s -n1 ${operands} <&3; printf '<%s>' "$?"; cat <&4; cat <&3; exec 3<&-; exec 4<&-`, "<0>abcdef\n"],
      ];
    })),
  ]) test(`cmp shared stdin opt-in=${optIn}: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode("abcdef\n");
    await writeFuseFile(fs, "/left", bytes);
    await writeFuseFile(fs, "/other", bytes);
    await linkFusePath(fs, "/left", "/hard");
    await symlinkFusePath(fs, "/left", "/sym");
    const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" } }).use(agentCommands());
    if (optIn) shell.use(cmpCommands({ replace: true }));
    try {
      const result = await shell.exec(script!, { signal: AbortSignal.timeout(5000) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(expected));
      for (const path of ["/left", "/hard", "/sym", "/other"]) assert.deepEqual(await readFuseFile(fs, path), bytes);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
