import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";
import type { ShellSessionState } from "../../src/index.js";

test("session turns keep saved associative keys aligned with values", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  const setup = 'declare -A a=([1]=one [2]=two [0]=zero); keys=("${!a[@]}")';
  const read = 'values=("${a[@]}"); for i in "${!keys[@]}"; do echo "${keys[i]}:${values[i]}"; done';
  try {
    const control = await shell.exec(`${setup}; ${read}`);
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(control.stdout, "1:one\n2:two\n0:zero\n");
    const first = await session.exec(setup);
    assert.equal(first.exitCode, 0, first.stderr);
    assert.equal(first.stdout, "");
    for (let turn = 0; turn < 2; turn++) {
      const next = await session.exec(read);
      assert.equal(next.exitCode, 0, next.stderr);
      assert.equal(next.stdout, control.stdout);
    }
    const isolated = await shell.exec('echo "${#a[@]}:${#keys[@]}:${#values[@]}"');
    assert.equal(isolated.exitCode, 0, isolated.stderr);
    assert.equal(isolated.stdout, "0:0:0\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("JSON session snapshots retain mixed associative key order after deletion and reinsertion", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const restored = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const setup = 'declare -A a=([last]=word [2]=two [01]=leading [0]=zero [1]=one); unset "a[2]"; a[2]=again';
  const read = 'printf "<%s>\\n" "${!a[@]}"; printf "<%s>\\n" "${a[@]}"';
  try {
    const control = await shell.exec(`${setup}; ${read}`);
    assert.equal(control.exitCode, 0, control.stderr);
    let snapshot: ShellSessionState | undefined;
    const first = await shell.exec(setup, { onState(state) { snapshot = state; } });
    assert.equal(first.exitCode, 0, first.stderr);
    assert.ok(snapshot);
    const result = await restored.exec(read, { state: JSON.parse(JSON.stringify(snapshot)) as ShellSessionState });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, control.stdout);
  } finally {
    await shell.dispose();
    await restored.dispose();
  }
});

test("session restore accepts array snapshots without explicit key order", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  try {
    const result = await shell.exec('printf "%s\\n" "${!a[@]}" "${a[@]}" "${!indexed[@]}" "${indexed[@]}"', {
      state: {
        cwd: "/",
        arrays: {
          a: { kind: "associative", elements: { first: "one", second: "two" } },
          indexed: { kind: "indexed", elements: { "4": "four", "1": "one" } },
        },
      },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "first\nsecond\none\ntwo\n1\n4\none\nfour\n");
  } finally {
    await shell.dispose();
  }
});
