import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("pinned command hash lookup agrees across session boundaries", async () => {
  const original = createRustWasmBash({ forceNative: true });
  const cold = createRustWasmBash({ forceNative: true });
  const setup = "hash -p /fixed/reference/audit-tool audit-tool";
  const probe = "hash -t audit-tool";
  try {
    const continuous = await original.exec(`${setup}\n${probe}`);
    const session = original.createSession();
    assert.equal((await session.exec(setup)).exitCode, 0);
    const restored = cold.createSession(JSON.parse(JSON.stringify(session.state)));
    for (const result of [continuous, await session.exec(probe), await restored.exec(probe)]) {
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "/fixed/reference/audit-tool\n", ""]);
    }
  } finally {
    await original.dispose();
    await cold.dispose();
  }
});

test("command hashes survive next-turn and cold JSON session restore", async () => {
  const original = createRustWasmBash({ cwd: "/", forceNative: true });
  const cold = createRustWasmBash({ cwd: "/", forceNative: true });
  const setup = "mkdir -p /bin; printf ':\\n' > /bin/hash-tool; chmod +x /bin/hash-tool; PATH=.:/bin; hash-tool; hash -p /fixed/reference/audit-tool audit-tool; hash -p '/雪/$(touch replayed) café' '工具'";
  const probe = "hash -t audit-tool; hash -t '工具'; hash; test ! -e /replayed";
  try {
    const continuous = await original.exec(`${setup}\n${probe}`);
    assert.equal(continuous.exitCode, 0, continuous.stderr);
    const session = original.createSession();
    assert.equal((await session.exec(setup)).exitCode, 0);
    const saved = JSON.parse(JSON.stringify(session.state));
    const next = await session.exec(probe);
    const restored = cold.createSession(saved);
    const resumed = await restored.exec(probe);
    for (const result of [next, resumed]) {
      assert.deepEqual(
        [result.exitCode, result.stdout, result.stderr],
        [continuous.exitCode, continuous.stdout, continuous.stderr],
      );
    }
    assert.deepEqual(saved.hashedCommands, {
      "hash-tool": { path: "/bin/hash-tool", hits: 1, checkDot: true },
      "audit-tool": { path: "/fixed/reference/audit-tool", hits: 0 },
      "工具": { path: "/雪/$(touch replayed) café", hits: 0 },
    });
    assert.deepEqual(restored.state.hashedCommands, saved.hashedCommands);
    assert.equal((await cold.exec("test ! -e /bin/hash-tool")).exitCode, 0);
    assert.equal((await restored.exec("hash -r")).exitCode, 0);
    assert.deepEqual(restored.state.hashedCommands, {});
    assert.equal((await restored.exec("hash -t audit-tool")).exitCode, 1);
  } finally {
    await original.dispose();
    await cold.dispose();
  }
});
