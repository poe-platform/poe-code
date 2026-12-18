import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("JSON sessions retain defining files for sourced functions", async () => {
  const { shell, fs, commands } = setup();
  const { shell: fresh } = setup({ fs, commands });
  const session = shell.createSession();
  await mkdirFusePath(fs, "/lib");
  await writeFuseFile(fs, "/lib/data", new TextEncoder().encode("library\n"));
  await writeFuseFile(fs, "/data", new TextEncoder().encode("wrong\n"));
  await writeFuseFile(fs, "/lib/jobs", new TextEncoder().encode(
    'get(){ say "${BASH_SOURCE[0]}"; say "$(<"${BASH_SOURCE[0]%/*}/data")"; }',
  ));
  const definition = 'source lib/jobs; localfn(){ say "${BASH_SOURCE[0]}"; }';
  const invocation = "get; localfn";
  const expected = ["lib/jobs\nlibrary\nenvironment\n", "", 0];
  try {
    const control = await shell.exec(`${definition}; ${invocation}`);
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

test("sessions still restore function text without source metadata", async () => {
  const { shell } = setup();
  try {
    const restored = await shell.exec("get", {
      state: { cwd: "/", functions: { get: 'get(){ say "${BASH_SOURCE[0]}"; }' } },
    });
    assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], ["environment\n", "", 0]);
  } finally {
    await shell.dispose();
  }
});
