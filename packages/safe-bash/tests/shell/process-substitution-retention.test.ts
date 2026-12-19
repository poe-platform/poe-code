import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { Budget, resolveLimits } from "../../src/shell/runtime.js";

for (const afterResources of [false, true]) {
  test(`execution cleanup retires one ${afterResources ? "finalizer" : "callback"} without running it`, async () => {
    const budget = new Budget(resolveLimits({}));
    let calls = 0;
    const cleanup = () => { calls++; };
    try {
      const retire = budget.executionCleanup.register(cleanup, afterResources);
      budget.executionCleanup.register(cleanup, afterResources);
      assert.equal(typeof retire, "function");
      retire();
      retire();
      assert.equal(calls, 0);
      await budget.executionCleanup.drain();
      retire();
      assert.equal(calls, 1);
      assert.deepEqual(budget.executionCleanup.failures, []);
    } finally { await budget.executionCleanup.drain(); budget.close(); }
  });
}

test("completed process substitutions release buffers and child storage before execution returns", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    for (const command of [': < <(say "$payload")', ': > >(:)']) {
      const { shell, fs } = setup({ env: { payload: 'v'.repeat(262144) } });
      const samples = [];
      let created = 0, released = 0;
      const create = fs.createAnonymous.bind(fs), release = fs.release.bind(fs);
      fs.createAnonymous = (...args) => { created++; return create(...args); };
      fs.release = (...args) => { released++; return release(...args); };
      async function* input() {
        for (let i = 0; i < 2; i++) {
          await new Promise(setImmediate);
          global.gc(); global.gc();
          samples.push(process.memoryUsage());
          assert.equal(released, created);
          yield new TextEncoder().encode('ok\\n');
        }
      }
      try {
        const result = await shell.exec('for i in {1..16}; do ' + command +
          '; done; read -r x; for i in {1..128}; do ' + command +
          '; done; read -r x; say "$i $x"', { stdin: input() });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '128 ok\\n', '']);
        assert.equal(released, created);
        for (const field of ['heapUsed', 'arrayBuffers']) {
          const retained = samples[1][field] - samples[0][field];
          assert.ok(retained < 2 * 1024 * 1024, command + ' retained ' + retained + ' bytes of ' + field);
        }
      } finally { await shell.dispose(); }
    }
  `], { stdio: "pipe" });
});
