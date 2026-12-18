import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const enabled of [true, false]) {
  test(`JSON sessions restore extended glob functions with extglob ${enabled ? "enabled" : "disabled"}`, async () => {
    const { shell } = setup();
    const { shell: fresh } = setup();
    const session = shell.createSession();
    const definition = 'shopt -s extglob\nf(){ case "$1" in @(yes|ok)) say hit;; *) say miss;; esac; }';
    const setupSource = `${definition}\nshopt ${enabled ? "-s" : "-u"} extglob`;
    const invocation = 'shopt -q extglob; say "$?"; shopt -s extglob; f yes; f no';
    const expected = [`${enabled ? 0 : 1}\nhit\nmiss\n`, "", 0];
    try {
      const control = await shell.exec(`${setupSource}\n${invocation}`);
      assert.deepEqual([control.stdout, control.stderr, control.exitCode], expected);
      const defined = await session.exec(setupSource);
      assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
      assert.equal(session.state?.options?.extglob, enabled);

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
}
