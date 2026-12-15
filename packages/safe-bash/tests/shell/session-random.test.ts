import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";
import type { ShellSessionState } from "../../src/index.js";

test("session turns continue RANDOM without consuming samples when capturing state", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  const setup = "RANDOM=123; x=$RANDOM";
  const read = 'echo "$RANDOM"';
  try {
    const control = await shell.exec(`${setup}; ${read}; ${read}`);
    assert.equal(control.exitCode, 0, control.stderr);
    assert.ok(control.stdout.startsWith("18229\n"));
    const first = await session.exec(setup);
    assert.equal(first.exitCode, 0, first.stderr);
    assert.equal(first.stdout, "");
    const idle = await session.exec(":");
    assert.equal(idle.exitCode, 0, idle.stderr);
    const second = await session.exec(read);
    const third = await session.exec(read);
    assert.equal(second.exitCode, 0, second.stderr);
    assert.equal(third.exitCode, 0, third.stderr);
    assert.equal(second.stdout + third.stdout, control.stdout);

    const reseed = await session.exec("RANDOM=123");
    assert.equal(reseed.exitCode, 0, reseed.stderr);
    const restarted = await session.exec(`${read}; ${read}`);
    assert.equal(restarted.exitCode, 0, restarted.stderr);
    assert.equal(restarted.stdout, (await shell.exec(`RANDOM=123; ${read}; ${read}`)).stdout);
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("serialized session snapshots resume independent RANDOM sequences", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  try {
    await session.exec("RANDOM=123; x=$RANDOM");
    const snapshot = JSON.parse(JSON.stringify(session.state)) as ShellSessionState;
    for (let copy = 0; copy < 2; copy++) {
      const result = await shell.exec('echo "$RANDOM"', { state: snapshot });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "18229\n");
    }
    assert.equal((await session.exec('echo "$RANDOM"')).stdout, "18229\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("independent shell.exec calls do not retain RANDOM progress", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  try {
    await shell.exec("RANDOM=123; x=$RANDOM");
    for (let invocation = 0; invocation < 2; invocation++) {
      const result = await shell.exec('echo "$RANDOM"');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "16807\n");
    }
  } finally {
    await shell.dispose();
  }
});

test("unsetting RANDOM keeps it an ordinary variable across session turns", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  try {
    const unset = await session.exec("unset RANDOM");
    assert.equal(unset.exitCode, 0, unset.stderr);
    assert.equal((await session.exec('echo "${RANDOM-unset}"')).stdout, "unset\n");
    const assigned = await session.exec("RANDOM=123");
    assert.equal(assigned.exitCode, 0, assigned.stderr);
    const result = await session.exec('echo "$RANDOM $RANDOM"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "123 123\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});
