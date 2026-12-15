import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

for (const name of ["RANDOM", "SECONDS", "EPOCHSECONDS", "EPOCHREALTIME", "SRANDOM"]) {
  test(`sessions keep ${name} ordinary after unset and reassignment`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    const session = shell.createSession();
    try {
      const setup = `unset ${name}; ${name}=fixed`;
      const read = `echo "$${name}"`;
      const control = await shell.exec(`${setup}; ${read}`);
      assert.equal(control.stdout, "fixed\n");
      assert.equal(control.exitCode, 0, control.stderr);
      const first = await session.exec(setup);
      assert.equal(first.stdout, "");
      assert.equal(first.exitCode, 0, first.stderr);
      const second = await session.exec(read);
      assert.equal(second.stdout, control.stdout);
      assert.equal(second.exitCode, control.exitCode);
      assert.equal(second.stderr, control.stderr);

      const snapshot = JSON.parse(JSON.stringify(session.state));
      const restored = await shell.exec(read, { state: snapshot });
      assert.equal(restored.stdout, "fixed\n");
      assert.equal(restored.exitCode, 0, restored.stderr);

      await session.exec(`unset ${name}`);
      assert.equal((await session.exec(read)).stdout, "\n");
      await session.exec(`${name}=later`);
      assert.equal((await session.exec(read)).stdout, "later\n");

      // Independent executions must still create a fresh dynamic binding.
      const independent = await shell.exec(read);
      assert.equal(independent.exitCode, 0, independent.stderr);
      assert.notEqual(independent.stdout.trim(), "");
      assert.ok(Number.isFinite(Number(independent.stdout)));
    } finally {
      await session.dispose();
      await shell.dispose();
    }
  });
}
