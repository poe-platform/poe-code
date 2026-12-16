import assert from "node:assert/strict";
import test from "node:test";
import { substituteBytes } from "safe-bash-command-envsubst";
import { createEnvsubstCommand } from "../../src/commands/envsubst/index.js";
import { run } from "./helpers.js";

test("envsubst treats inherited object properties as unset variables", async () => {
  // GNU gettext-runtime 0.22.5 substitutes an unset variable with empty output.
  for (const env of [{}, Object.create(null), { constructor: "bound" }]) {
    const input = "$constructor|${constructor}|$toString|${__proto__}|$MISSING";
    const expected = Object.hasOwn(env, "constructor") ? "bound|bound|||" : "||||";
    assert.equal(new TextDecoder().decode(substituteBytes(new TextEncoder().encode(input), env, undefined, 100)), expected);
    const result = await run("envsubst", [], { stdin: input, env, commands: [createEnvsubstCommand()] });
    try {
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, "");
      assert.equal(Object.keys(env).length, Object.hasOwn(env, "constructor") ? 1 : 0);
    } finally { await result.fs.destroy(); }
  }
});
