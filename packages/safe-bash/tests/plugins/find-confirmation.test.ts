import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { collectBytes } from "../../src/contracts/index.js";
import { fixture } from "../commands/helpers.js";

for (const action of ["-ok", "-okdir"]) test(`bundled find ${action} confirms virtual commands with empty child stdin`, async t => {
  const fs = await fixture({ a: "" });
  const calls: unknown[] = [];
  const shell = new Shell({ fs, cwd: "/" }).use(findCommands()).use({
    name: "record-confirmation",
    setup(host) {
      host.commands.register({ name: "record", async execute(context) {
        calls.push([context.cwd, context.args, await collectBytes(context.stdin, {})]);
        return { exitCode: 0 };
      } });
    },
  });
  t.after(() => shell.dispose());
  const result = await shell.exec(`find /work/a /work/a ${action} record {} \\; -o -print`, { stdin: "n\ny\nunrelated" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/work/a\n");
  assert.equal(result.stderr, "< record ... /work/a > ? < record ... /work/a > ? ");
  assert.deepEqual(calls, [[action === "-okdir" ? "/work" : "/", [action === "-okdir" ? "./a" : "/work/a"], new Uint8Array()]]);
});

for (const action of ["-okdir", "-execdir"]) test(`bundled find ${action} keeps child invocation inside pipelines`, async t => {
  const fs = await fixture({ a: "" });
  const shell = new Shell({ fs, cwd: "/" }).use(findCommands()).use({
    name: "copy-confirmation-output",
    setup(host) {
      host.commands.register({ name: "copy", async execute(context) {
        await context.stdout.write(await collectBytes(context.stdin, {}));
        return { exitCode: 0 };
      } });
    },
  });
  t.after(() => shell.dispose());
  const result = await shell.exec(`find /work/a ${action} pwd \\; | copy`, { stdin: "y\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/work\n");
  assert.equal(result.stderr, action === "-okdir" ? "< pwd ... /work/a > ? " : "");
});
