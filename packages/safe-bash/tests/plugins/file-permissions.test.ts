import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file treats unreadable operands as results and preserves their contents", async t => {
  const fs = await fixture({ denied: "secret", ok: "hello\n" });
  await setattrFusePath(fs, "/work/denied", { mode: 0 });
  const shell = new Shell({ fs, cwd: "/work" }).use(fileCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("file denied ok");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "denied: regular file, no read permission\nok:     ASCII text\n");
  await setattrFusePath(fs, "/work/denied", { mode: 0o600 });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/denied")), "secret");
});
