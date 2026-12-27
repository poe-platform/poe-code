import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "../src/commands/yq/index.js";

for (const [expression, tag] of [[".a *=c .b", "!goat"], [".a = .a *c .b", "!horse"]] as const) {
  test(`bundled yq preserves merge tag precedence: ${expression}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments([expression, "-"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: toByteSource("a: !horse\n  cat: meow\nb: !goat\n  dog: woof\n"),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0,
        `a: ${tag}\n  cat: meow\n  dog: woof\nb: !goat\n  dog: woof\n`, ""]);
    } finally { await fs.destroy(); }
  });
}
