import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";
import type { ShellSessionState } from "../../src/index.js";

for (const [option, flag, source, expected] of [
  ["errtrace", "E", "trap 'echo rollback' ERR; f() { false; echo next; }; f", "rollback\nnext\n"],
  ["functrace", "T", "trap 'echo returned' RETURN; f() { echo next; }; f", "next\nreturned\n"],
] as const) {
  test(`sessions preserve ${option} for traps installed after resumption`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    try {
      const control = await shell.exec(`set -${flag}; ${source}`);
      assert.equal(control.stdout, expected);
      assert.equal(control.stderr, "");
      assert.equal(control.exitCode, 0);

      let snapshot: ShellSessionState | undefined;
      const setup = await shell.exec(`set -${flag}`, { onState(state) { snapshot = state; } });
      assert.equal(setup.exitCode, 0, setup.stderr);
      assert.ok(snapshot);
      for (const state of [snapshot, JSON.parse(JSON.stringify(snapshot))]) {
        const resumed = await shell.exec(source, { state });
        assert.equal(resumed.stdout, expected);
        assert.equal(resumed.stderr, "");
        assert.equal(resumed.exitCode, 0);
      }
      assert.equal(snapshot.options?.[option], true);

      const session = shell.createSession(snapshot);
      assert.equal((await session.exec(source)).stdout, expected);
      assert.equal((await session.exec(`set +${flag}`)).exitCode, 0);
      assert.ok(session?.state);
      assert.equal(session.state.options?.[option], false);
      assert.equal((await session.exec(source)).stdout, "next\n");
      assert.equal((await shell.exec(source, { state: { ...snapshot, options: {} } })).stdout, "next\n");
      assert.equal((await shell.exec(source)).stdout, "next\n");
    } finally {
      await shell.dispose();
    }
  });
}
