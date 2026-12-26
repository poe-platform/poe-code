import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("byte values survive next-turn and cold JSON session checkpoints", async () => {
  const original = createRustWasmBash({ cwd: "/", forceNative: true });
  const cold = createRustWasmBash({ cwd: "/", forceNative: true });
  const setup = String.raw`value=$'\377\376'; declare -a arr=([3]=$'\200x'); declare -A map=([key]=$'\201'); set -- $'\377x'; label='雪 café  $(touch /replayed)'; printf setup >> /setup-count`;
  const probe = `printf '%s|%s|%s|%s|%s' "$value" "\${arr[3]}" "$1" "\${map[key]}" "$label"; test ! -e /replayed`;
  try {
    const continuous = await original.exec(`${setup}\n${probe}`);
    assert.equal(continuous.exitCode, 0, continuous.stderr);
    assert.equal(continuous.stderr, "");
    assert.deepEqual(continuous.stdoutBytes, new Uint8Array([
      255, 254, 124, 128, 120, 124, 255, 120, 124, 129, 124,
      ...new TextEncoder().encode("雪 café  $(touch /replayed)"),
    ]));
    const session = original.createSession();
    assert.equal((await session.exec(setup)).exitCode, 0);
    const snapshot = JSON.parse(JSON.stringify(session.state));
    const restored = cold.createSession(snapshot);
    for (const result of [await session.exec(probe), await restored.exec(probe)]) {
      assert.deepEqual([result.exitCode, result.stdoutBytes, result.stderr],
        [continuous.exitCode, continuous.stdoutBytes, continuous.stderr]);
    }
    assert.deepEqual(snapshot.variables.value, [255, 254]);
    assert.deepEqual(snapshot.arrays.arr.elements, { 3: [128, 120] });
    assert.deepEqual(snapshot.arrays.map.elements, { key: [129] });
    assert.deepEqual(snapshot.positionalParams, [[255, 120]]);
    assert.equal(snapshot.variables.label, "雪 café  $(touch /replayed)");
    assert.equal((await original.exec("cat /setup-count")).stdout, "setupsetup");
    assert.equal((await cold.exec("test ! -e /setup-count")).exitCode, 0);
  } finally {
    await original.dispose();
    await cold.dispose();
  }
});

test("public sessions accept byte arrays in typed state without evaluating values", async () => {
  const shell = createRustWasmBash({ cwd: "/", forceNative: true });
  try {
    const session = shell.createSession({
      cwd: "/",
      variables: { value: [255, 128] },
      arrays: { a: { kind: "indexed", elements: { 3: [254] }, assigned: true } },
      positionalParams: [[253, 120]],
    });
    const result = await session.exec(`printf '%s|%s|%s' "$value" "\${a[3]}" "$1"`);
    assert.deepEqual([result.exitCode, result.stdoutBytes, result.stderr],
      [0, new Uint8Array([255, 128, 124, 254, 124, 253, 120]), ""]);
    const literal = "雪 café  $(touch /replayed)";
    session.state = {
      cwd: "/",
      variables: { value: Array.from(new TextEncoder().encode(literal)), empty: [] },
      arrays: { a: { kind: "associative", elements: { key: [128], empty: [] }, assigned: true } },
      positionalParams: [[], "text", [255]],
    };
    const mixed = await session.exec(`printf '%s|%s|%s|%s|%s|%s|%s' "$value" "$empty" "\${a[key]}" "\${a[empty]}" "$1" "$2" "$3"; test ! -e /replayed`);
    assert.deepEqual([mixed.exitCode, mixed.stdoutBytes, mixed.stderr], [0, new Uint8Array([
      ...new TextEncoder().encode(literal), 124, 124, 128, 124, 124, 124,
      ...new TextEncoder().encode("text|"), 255,
    ]), ""]);
  } finally {
    await shell.dispose();
  }
});
