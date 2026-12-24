import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("native WASM enable persists builtin state and isolates child shells", async () => {
  const shell = new RustWasmBash({ forceNative: true });
  const session = shell.createSession();
  try {
    for (const [script, expected] of [
      ["enable -n echo; enable echo", [0, "", ""]],
      ["enable -n echo; enable -n", [0, "enable -n echo\n", ""]],
      ["builtin echo hidden", [1, "", "builtin: echo: not a shell builtin\n"]],
      ["command -v echo; type -t echo; echo external", [0, "/bin/echo\nfile\nexternal\n", ""]],
      ["(enable echo; builtin echo child); enable -n", [0, "child\nenable -n echo\n", ""]],
      ["bash -c 'builtin echo fresh'; enable -n", [0, "fresh\nenable -n echo\n", ""]],
      ["enable echo; builtin echo restored", [0, "restored\n", ""]],
      ["enable missing", [1, "", "enable: missing: not a shell builtin\n"]],
    ]) {
      const result = await session.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], expected, script);
    }
    const independent = await shell.exec("builtin echo independent");
    assert.deepEqual([independent.exitCode, independent.stdout, independent.stderr], [0, "independent\n", ""]);
    assert.equal(shell._companion, null);
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});
