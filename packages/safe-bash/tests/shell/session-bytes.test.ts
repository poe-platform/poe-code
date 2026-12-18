import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";
import type { ShellSessionState } from "../../src/index.js";

test("session snapshots preserve scalar, indexed, associative and positional bytes", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(agentCommands());
  const restored = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(agentCommands());
  const setup = String.raw`x=$'\xff'; a=([3]="$x"); declare -A map=([key]="$x"); set -- "$x"`;
  const read = 'printf "%q\\n" "$x" "${a[3]}" "${map[key]}" "$1"';
  try {
    const control = await shell.exec(`${setup}; ${read}`);
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(control.stdout, "$'\\377'\n".repeat(4));
    let snapshot: ShellSessionState | undefined;
    const first = await shell.exec(setup, { onState(state) { snapshot = state; } });
    assert.equal(first.exitCode, 0, first.stderr);
    assert.ok(snapshot);
    for (const state of [snapshot, JSON.parse(JSON.stringify(snapshot)) as ShellSessionState]) {
      const result = await restored.exec(read, { state });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, control.stdout);
      const override = await restored.exec(read, { state, env: { x: "override" } });
      assert.equal(override.exitCode, 0, override.stderr);
      assert.equal(override.stdout, "override\n" + "$'\\377'\n".repeat(3));
    }
    const session = restored.createSession(JSON.parse(JSON.stringify(snapshot)) as ShellSessionState);
    try {
      assert.equal((await session.exec(read)).stdout, control.stdout);
      assert.equal((await session.exec(read)).stdout, control.stdout);
      const changed = await session.exec(`x=changed; a[3]=changed; set -- changed; ${read}`);
      assert.equal(changed.exitCode, 0, changed.stderr);
      assert.equal(changed.stdout, "changed\nchanged\n$'\\377'\nchanged\n");
    } finally {
      await session.dispose();
    }
  } finally {
    await shell.dispose();
    await restored.dispose();
  }
});

test("JSON session snapshots preserve ordinary UTF-8 and explicit variable overrides", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  try {
    const first = await session.exec('x="café 😀"; a=("$x"); set -- "$x"');
    assert.equal(first.exitCode, 0, first.stderr);
    const state = JSON.parse(JSON.stringify(session.state)) as ShellSessionState;
    const read = 'printf "%s\\n" "$x" "${a[0]}" "$1"';
    const result = await shell.exec(read, { state });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "café 😀\n".repeat(3));
    const override = await shell.exec(read, { state, env: { x: "override" } });
    assert.equal(override.exitCode, 0, override.stderr);
    assert.equal(override.stdout, "override\ncafé 😀\ncafé 😀\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});
