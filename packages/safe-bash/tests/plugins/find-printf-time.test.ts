import assert from "node:assert/strict";
import test from "node:test";
import { setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find prints nanoseconds and honors the shell's virtual timezone", async t => {
  const fs = await fixture({ a: "" });
  await setattrFusePath(fs, "/work/a", { mtimeNs: 1_590_969_600_123_456_789n });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("TZ=America/New_York find a -printf '%T+|%T@|%p\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const [calendar, epoch, path] = result.stdout.trimEnd().split("|");
  assert.equal(calendar, "2020-05-31+20:00:00.123456789");
  assert.equal(Number(epoch), Number("1590969600.123456789"));
  assert.equal(path, "a");
});
