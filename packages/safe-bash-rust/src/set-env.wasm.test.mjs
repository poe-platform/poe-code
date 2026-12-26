import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const keys = ["ORDINARY", "__proto__", "constructor", "toString"];

async function assertEnvironment(shell, key, value) {
  const sync = shell.execSync(`printenv ${key}`);
  const asyncResult = await shell.exec(`printenv ${key}`);
  for (const result of [sync, asyncResult]) {
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${value}\n`, ""]);
  }
  for (const env of [shell.state.env, sync.env, asyncResult.env]) {
    assert.equal(Object.getPrototypeOf(env), Object.prototype);
    assert.equal(Object.hasOwn(env, key), true);
    assert.equal(env[key], value);
    assert.deepEqual(JSON.parse(JSON.stringify(env)), { [key]: value });
  }
}

for (const key of keys) {
  for (const seeded of [false, true]) {
    test(`Rust setEnv preserves own ${key} metadata (${seeded ? "constructor seed" : "new entry"})`, async () => {
      const shell = await createRustWasmBash({
        forceNative: true,
        env: seeded ? { [key]: "seeded" } : {},
      });
      try {
        if (seeded) await assertEnvironment(shell, key, "seeded");
        for (const value of ["created", "replaced", ""]) {
          shell.setEnv(key, value);
          await assertEnvironment(shell, key, value);
        }
      } finally {
        await shell.dispose();
      }
      assert.throws(() => shell.execSync("true"), /disposed/);
      await assert.rejects(shell.exec("true"), /disposed/);
    });
  }
}

test("Rust setEnv rejects invalid entries without changing native or public environment", async () => {
  const env = Object.fromEntries(keys.map(key => [key, "retained"]));
  const shell = await createRustWasmBash({ forceNative: true, env });
  try {
    const before = shell.execSync("env").stdout;
    const invalid = [
      ["BAD\0NAME", "value"],
      ["BAD=NAME", "value"],
      ...["NEW", ...keys].flatMap(key =>
        [undefined, null, 42, {}, "bad\0value"].map(value => [key, value])),
    ];
    for (const [key, value] of invalid) {
      assert.throws(() => shell.setEnv(key, value), {
        name: "TypeError", message: "Invalid environment entry",
      });
      const sync = shell.execSync("env");
      const asyncResult = await shell.exec("env");
      for (const result of [sync, asyncResult]) {
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, before, ""]);
      }
      for (const actual of [shell.state.env, sync.env, asyncResult.env]) {
        assert.deepEqual(actual, env);
        assert.equal(JSON.stringify(actual), JSON.stringify(env));
      }
    }
  } finally {
    await shell.dispose();
  }
});
