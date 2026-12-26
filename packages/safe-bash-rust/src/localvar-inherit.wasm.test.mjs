import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("localvar_inherit works through the native adapter and session snapshots", async () => {
  const shell = createRustWasmBash({ forceNative: true });
  const cold = createRustWasmBash({ forceNative: true });
  try {
    const result = await shell.exec('shopt -s localvar_inherit; value=outer; f() { local value; printf "%s" "$value"; }; f');
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "outer", ""]);
    for (const enabled of [false, true]) {
      const session = shell.createSession();
      const flag = enabled ? "s" : "u";
      const setup = await session.exec(`shopt -${flag} localvar_inherit; value=outer; f() { local value; printf "%s" "\${value-unset}"; }`);
      assert.deepEqual([setup.exitCode, setup.stderr], [0, ""]);
      const snapshot = JSON.parse(JSON.stringify(session.state));
      assert.equal(snapshot.options.localvar_inherit, enabled);
      const restored = cold.createSession(snapshot);
      for (const current of [session, restored]) {
        const result = await current.exec("shopt -p localvar_inherit; f");
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `shopt -${flag} localvar_inherit\n${enabled ? "outer" : "unset"}`, ""]);
      }
    }
  } finally {
    await shell.dispose();
    await cold.dispose();
  }
});
