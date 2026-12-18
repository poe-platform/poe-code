import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled hexdump preserves control precision and hexadecimal flags through redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(hexdumpCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('hexdump -v -e \'1/1 "[%.1_c]"\' -e \'1/1 "[%#.4_u]\\n"\' > /output', {
    stdin: Uint8Array.of(0, 128, 65), env: { LC_ALL: "C" },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "[\\][nul]\n[2][0x0080]\n[A][A]\n");
});
