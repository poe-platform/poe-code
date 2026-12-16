import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find quits before later actions while flushing pending commands", async t => {
  const fs = await fixture({ keep: "keep" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find keep missing -exec printf '%s\\n' {} + -quit , -print -delete");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "keep\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/keep")), "keep");
});
