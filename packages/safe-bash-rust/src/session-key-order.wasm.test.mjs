import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("session restore honors explicit associative key order from JSON", async () => {
  const bash = new RustWasmBash({ cwd: "/" });
  try {
    const session = bash.createSession({
      cwd: "/",
      arrays: {
        kv: {
          kind: "associative",
          assigned: true,
          elements: { 2: "two", 10: "ten", z: "zed" },
          keyOrder: ["10", "2", "z"],
        },
      },
    });
    const result = await session.exec('printf "%s\\n" "${!kv[@]}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "10\n2\nz\n");
  } finally {
    await bash.dispose();
  }
});

test("session snapshots preserve numeric associative keys through JSON round trips", async () => {
  const bash = new RustWasmBash({ cwd: "/" });
  try {
    const session = bash.createSession();
    await session.exec("declare -A kv=([10]=ten [2]=two [z]=zed)");
    const state = JSON.parse(JSON.stringify(session.state));
    assert.deepEqual(state.arrays.kv.keyOrder, ["10", "2", "z"]);
    const restored = bash.createSession(state);
    const result = await restored.exec('echo "${!kv[@]}"; echo "${kv[@]}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "10 2 z\nten two zed\n");
  } finally {
    await bash.dispose();
  }
});
