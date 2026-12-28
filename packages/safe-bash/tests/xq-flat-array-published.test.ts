import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { xqCommands } from "../src/commands/xq/index.js";
import { jqCommands } from "../src/commands/jq/index.js";

test("registered XQ handles flat literals and ranges through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(xqCommands());
  try {
    // Recorded Python xq 3.4.3 / xmltodict 0.13.0 / jq 1.7 outputs.
    for (const [count, length, endpoints] of [
      [128, "<r>128</r>\n", "<r>0</r>\n<r>127</r>\n"],
      [2048, "<r>2048</r>\n", "<r>0</r>\n<r>2047</r>\n"],
    ] as const) {
      for (const array of [
        `[${Array.from({ length: count }, (_, i) => i).join(",")}]`,
        `[range(0;${count})]`,
      ]) {
        for (const [operation, expected] of [["length", length], [".[0], .[-1]", endpoints]]) {
          const result = await shell.exec(`xq -x '{"r": (${array} | ${operation})}'`, { stdin: "<r/>" });
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
        }
      }
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("public WASM jq retains its flat-array behavior", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(jqCommands());
  try {
    const array = `[${Array.from({ length: 2048 }, (_, i) => i).join(",")}]`;
    const result = await shell.exec(`jq -nc '{"r": (${array} | length)}'`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '{"r":2048}\n', ""]);
  } finally { await shell.dispose(); await fs.destroy(); }
});
