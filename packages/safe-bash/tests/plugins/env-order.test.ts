import assert from "node:assert/strict";
import test from "node:test";
import { createEnvCommand } from "../../src/commands/env/index.js";
import { run } from "../commands/helpers.js";

test("bundled env preserves numeric insertion order through its child executor", async () => {
  const command = createEnvCommand({ execute: child => command.execute(child) });
  const result = await run("env", ["-i", "2=b", "1=a", "__proto__=safe", "env", "-0"], { commands: [command] });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, ["2=b", "1=a", "__proto__=safe", ""].join("\0"));
});
