import assert from "node:assert/strict";
import test from "node:test";
import { createEnvsubstCommand } from "../../src/commands/envsubst/index.js";
import { run } from "./helpers.js";

test("envsubst's published command exposes GNU help and option diagnostics", async () => {
  const commands = [createEnvsubstCommand()];
  const help = await run("envsubst", ["--help"], { commands });
  try {
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.includes("When --variables is used, standard input is ignored"));
    assert.ok(help.stdout.endsWith("or by email to <bug-gettext@gnu.org>.\n"));
  } finally { await help.fs.destroy(); }
  const invalid = await run("envsubst", ["--v"], { commands });
  try {
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "envsubst: option '--v' is ambiguous; possibilities: '--variables' '--version'\nTry 'envsubst --help' for more information.\n");
  } finally { await invalid.fs.destroy(); }
});
