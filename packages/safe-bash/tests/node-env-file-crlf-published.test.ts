import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { nodeCommands } from "../src/commands/node/index.js";

test("bundled node normalizes CRLF in quoted multiline env-file values", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(nodeCommands());
  try {
    await writeFuseFile(fs, "/settings.env", new TextEncoder().encode(
      'DOUBLE="one\r\ntwo"\r\nSINGLE=\'one\r\ntwo\'\r\nBACKTICK=`one\r\ntwo`\r\nB=three\r\n',
    ));
    const result = await shell.exec("node --env-file=settings.env -e 'console.log(JSON.stringify([process.env.DOUBLE,process.env.SINGLE,process.env.BACKTICK,process.env.B]))'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["one\\ntwo","one\\ntwo","one\\ntwo","three"]\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
