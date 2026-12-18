import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/shell.js";
import { jqCommands } from "../src/commands/jq/index.js";

test("bundled jq uses the shell invocation's color palette and monochrome override", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(jqCommands());
  try {
    assert.partialDeepStrictEqual(await shell.exec("JQ_COLORS=31:32:33:34:35:36:37:90:91 jq -cC .", { stdin: "null" }), {
      exitCode: 0, stdout: "\x1b[31mnull\x1b[0m\n", stderr: "",
    });
    assert.partialDeepStrictEqual(await shell.exec("JQ_COLORS=31:32:33:34:35:36:37:90:91 jq -cCM .", { stdin: "null" }), {
      exitCode: 0, stdout: "null\n", stderr: "",
    });
  } finally { await shell.dispose(); }
});
