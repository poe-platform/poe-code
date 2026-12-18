import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import test from "node:test";
import { setup } from "./helpers.js";

test("prefix expansion batches unrelated names without per-name promises", async context => {
  const counts: number[] = [];
  for (const count of [64, 512]) {
    const env = Object.fromEntries(Array.from({ length: count }, (_, index) => [`other${index}`, "x"]));
    const { shell } = setup({ env });
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    try {
      await shell.exec("status 0");
      hook.enable();
      const result = await shell.exec('targetOne=ok; for i in {1..16}; do set -- "${!target@}"; done; args "$@"');
      hook.disable();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["targetOne"]');
      counts.push(promises);
    } finally { hook.disable(); await shell.dispose(); }
  }
  context.diagnostic(`promise counts for 64 and 512 unrelated names: ${counts.join(", ")}`);
  assert.ok(counts[1]! - counts[0]! < 2048, `per-name promises: ${counts.join(", ")}`);
});

test("prefix expansion still yields while rejecting unrelated names", async () => {
  const controller = new AbortController();
  const reason = { cancelled: "unrelated prefix names" };
  const env = Object.fromEntries(Array.from({ length: 4000 }, (_, index) => [`other${index}`, "x"]));
  const { shell } = setup({ env });
  let dispatched = false;
  shell.register({ name: "effect", execute() { dispatched = true; return { exitCode: 0 }; } });
  try {
    await shell.exec("status 0");
    const pending = shell.exec('effect "${!target@}"', { signal: controller.signal });
    const timer = setTimeout(() => controller.abort(reason), 0);
    try {
      await assert.rejects(pending, error => error === reason);
      assert.equal(dispatched, false);
    } finally { clearTimeout(timer); }
    assert.equal((await shell.exec("status 0")).exitCode, 0);
  } finally { await shell.dispose(); }
});
