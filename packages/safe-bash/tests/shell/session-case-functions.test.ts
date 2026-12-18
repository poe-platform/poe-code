import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("JSON sessions preserve case functions with a literal esac pattern", async () => {
  const { shell } = setup();
  const { shell: fresh } = setup();
  const session = shell.createSession();
  const definition = 'classify(){ case "$1" in (esac) say close;; (*) say token;; esac; }';
  const invocation = "classify word; classify esac";
  const expected = ["token\nclose\n", "", 0];
  try {
    const control = await shell.exec(`${definition}\n${invocation}`);
    assert.deepEqual([control.stdout, control.stderr, control.exitCode], expected);
    const defined = await session.exec(definition);
    assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
    const original = await shell.exec(invocation, { state: session.state });
    assert.deepEqual([original.stdout, original.stderr, original.exitCode], expected);

    const state = JSON.parse(JSON.stringify(session.state));
    for (const target of [shell, fresh]) {
      const restored = await target.exec(invocation, { state });
      assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], expected);
    }
  } finally {
    await session.dispose();
    await shell.dispose();
    await fresh.dispose();
  }
});
