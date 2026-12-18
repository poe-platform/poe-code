import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnvCommand } from "../../src/commands/env/index.js";
import { setup } from "./helpers.js";

test("published env reserves shared memory before dispatch and keeps the parent unchanged", async t => {
 const { shell, commands } = setup({ env: { KEEP: "parent" } });
 t.after(() => shell.dispose());
 let calls = 0;
 commands.register(createEnvCommand());
 commands.register({ name: "child", execute(context) {
  calls++;
  assert.equal(context.env.KEEP, "child");
  return { exitCode: 23 };
 } });
 await assert.rejects(shell.exec("env KEEP=child child", { limits: { maxMemoryBytes: 0 } }), { limit: "maxMemoryBytes" });
 assert.equal(calls, 0);
 assert.equal((await shell.exec("env KEEP=child child")).exitCode, 23);
 assert.equal(calls, 1);
 assert.equal((await shell.exec("envget KEEP")).stdout, "parent");
});
