import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const enabled of [true, false]) {
  test(`sessions preserve extdebug ${enabled ? "enabled" : "disabled"} for DEBUG command skipping`, async () => {
    const { shell } = setup();
    const { shell: fresh } = setup();
    const session = shell.createSession();
    const setupSource = `shopt -s extdebug${enabled ? "" : "; shopt -u extdebug"}`;
    const source = `trap 'if [[ $BASH_COMMAND = "say skip" ]]; then false; else true; fi' DEBUG; say skip; say end`;
    const expected = [enabled ? "end\n" : "skip\nend\n", "", 0];
    try {
      const control = await shell.exec(`${setupSource}\n${source}`);
      assert.deepEqual([control.stdout, control.stderr, control.exitCode], expected);
      const configured = await session.exec(setupSource);
      assert.deepEqual([configured.stdout, configured.stderr, configured.exitCode], ["", "", 0]);

      for (const state of [session.state, JSON.parse(JSON.stringify(session.state))]) {
        const resumed = await fresh.exec(source, { state });
        assert.deepEqual([resumed.stdout, resumed.stderr, resumed.exitCode], expected);
      }
      assert.ok(session?.state);
      assert.equal(session.state.options?.extdebug, enabled);
      const resumed = await session.exec(source);
      assert.deepEqual([resumed.stdout, resumed.stderr, resumed.exitCode], expected);

      const legacy = await fresh.exec(source, { state: { ...session.state, options: {} } });
      assert.deepEqual([legacy.stdout, legacy.stderr, legacy.exitCode], ["skip\nend\n", "", 0]);
    } finally {
      await session.dispose();
      await shell.dispose();
      await fresh.dispose();
    }
  });
}

test("restoring extdebug preserves independently overridden tracing options", async () => {
  const { shell } = setup();
  const session = shell.createSession();
  try {
    for (const source of ["shopt -s extdebug; set +ET", "shopt -u extdebug; set -ET"]) {
      const configured = await session.exec(source);
      assert.equal(configured.exitCode, 0, configured.stderr);
      const restored = await shell.exec('say "$BASHOPTS" "$SHELLOPTS"', {
        state: JSON.parse(JSON.stringify(session.state)),
      });
      const control = await shell.exec(`${source}; say "$BASHOPTS" "$SHELLOPTS"`);
      assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], [control.stdout, "", 0]);
    }
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});
