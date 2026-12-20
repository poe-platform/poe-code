import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("bundled svgo lists the same plugins with tiny SVG input allowances", async () => {
  const fs = createMemoryFuseFileSystem();
  let expected: string | undefined;
  try {
    for (const command of [createSvgoCommand(), ...[1, 2, 3, 6, 12, 48, 192].map(maxInputBytes => createSvgoCommand({ limits: { maxInputBytes } }))]) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "svgo", args: ["--show-plugins"], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.ok(stdout.includes("[ preset-default ]"));
      expected ??= stdout;
      assert.equal(stdout, expected);
    }
  } finally { await fs.destroy(); }
});
