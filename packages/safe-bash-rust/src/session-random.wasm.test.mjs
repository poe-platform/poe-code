import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("seeded RANDOM continues across next-turn and cold JSON session restore", async () => {
  const original = createRustWasmBash({ cwd: "/", forceNative: true });
  const cold = createRustWasmBash({ cwd: "/", forceNative: true });
  const setup = "RANDOM=42; first=$RANDOM; label='雪 café $(touch /replayed)'; printf setup >> /setup-count";
  const probe = "printf '%s|%s\\n' \"$first\" \"$RANDOM\"; printf '%s\\n' \"$label\"; test ! -e /replayed";
  try {
    const continuous = await original.exec(`${setup}\n${probe}`);
    assert.deepEqual([continuous.exitCode, continuous.stdout, continuous.stderr],
      [0, "17772|26794\n雪 café $(touch /replayed)\n", ""]);
    const session = original.createSession();
    assert.equal((await session.exec(setup)).exitCode, 0);
    const snapshot = JSON.parse(JSON.stringify(session.state));
    const restored = cold.createSession(snapshot);
    for (const result of [await session.exec(probe), await restored.exec(probe)]) {
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [continuous.exitCode, continuous.stdout, continuous.stderr]);
    }
    assert.equal(snapshot.randomSeed, 705894);
    assert.equal(snapshot.variables.RANDOM, "42");
    assert.equal(snapshot.variables.label, "雪 café $(touch /replayed)");
    assert.equal((await original.exec("cat /setup-count")).stdout, "setupsetup");
    assert.equal((await cold.exec("test ! -e /setup-count")).exitCode, 0);
    const uninterrupted = await original.exec("RANDOM=42; first=$RANDOM; second=$RANDOM; echo $RANDOM");
    for (const resumed of [session, restored]) {
      const result = await resumed.exec("echo $RANDOM");
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [uninterrupted.exitCode, uninterrupted.stdout, uninterrupted.stderr]);
    }
  } finally {
    await original.dispose();
    await cold.dispose();
  }
});

for (const [setup, expected] of [
  ["unset RANDOM", "unset\n"],
  ["unset RANDOM; RANDOM='雪 café $(touch /replayed)'", "雪 café $(touch /replayed)\n"],
]) {
  test(`disabled RANDOM survives session restore: ${setup}`, async () => {
    const original = createRustWasmBash({ cwd: "/", forceNative: true });
    const cold = createRustWasmBash({ cwd: "/", forceNative: true });
    try {
      const session = original.createSession();
      assert.equal((await session.exec(setup)).exitCode, 0);
      const restored = cold.createSession(JSON.parse(JSON.stringify(session.state)));
      for (const resumed of [session, restored]) {
        const result = await resumed.exec("printf '%s\\n' \"${RANDOM-unset}\"; test ! -e /replayed");
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
      }
    } finally {
      await original.dispose();
      await cold.dispose();
    }
  });
}
