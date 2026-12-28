import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { prCommands } from "../src/commands/pr/index.js";
import { printfCommands } from "../src/commands/printf/index.js";

test("bundled pr wraps line numbering at the signed 32-bit boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" } }).use(prCommands()).use(printfCommands());
  try {
    await writeFuseFile(fs, "/input", new TextEncoder().encode("a\nb\nc\nd\n"));
    // Recorded GNU coreutils 9.4 bytes with LC_ALL=C.
    for (const [width, expected] of [
      [11, " 2147483647:a\n-2147483648:b\n-2147483647:c\n-2147483646:d\n"],
      [2, "47:a\n48:b\n47:c\n46:d\n"],
    ] as const) {
      for (const script of [
        `printf 'a\\nb\\nc\\nd\\n' | pr -t -n:${width} -N2147483647`,
        `pr -t -n:${width} -N2147483647 /input`,
      ]) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const { stdout, stderr, exitCode } = await shell.exec(script);
          assert.deepEqual({ stdout, stderr, exitCode }, { stdout: expected, stderr: "", exitCode: 0 }, script);
        }
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
