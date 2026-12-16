import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnvCommand } from "../../src/commands/env/index.js";
import { setup } from "./helpers.js";

test("published env preserves setup and child statuses through the shell", async context => {
  const { shell, commands } = setup({ env: { KEEP: "parent" } });
  context.after(() => shell.dispose());
  commands.register(createEnvCommand());
  for (const [source, status, stderr] of [
    ["env -a", 125, "env: option requires an argument -- 'a'\n"],
    ["env --bad -S 'status 7'", 125, "env: unrecognized option '--bad'\n"],
    ["env -S 'status 7'", 7, ""],
  ] as const) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, status, source);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, stderr);
  }
  assert.equal((await shell.exec("envget KEEP")).stdout, "parent");
});
