import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnvCommand } from "../../src/commands/env/index.js";
import { setup } from "./helpers.js";

test("env requires a child for argv0 and chdir through the published adapter", async t => {
  const { shell, commands } = setup({ env: { KEEP: "parent" } });
  t.after(() => shell.dispose());
  commands.register(createEnvCommand());
  for (const [script, option] of [
    ["env -a name", "--argv0 (-a)"],
    ["env -C /missing ADDED=value", "--chdir (-C)"],
  ] as const) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 125);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `env: must specify command with ${option}\n`);
  }
  const result = await shell.exec("env -C / -a name args payload");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '["payload"]');
  assert.equal(result.stderr, "");
  assert.equal((await shell.exec("envget KEEP ADDED")).stdout, "parent|<unset>");
});
