import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

test("sessions retain the SECONDS origin, elapsed time, assignments and unset state", async (t) => {
  let now = 20_000_000;
  t.mock.method(Date, "now", () => now);
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  try {
    const check = "if ((SECONDS>9000)); then echo expired; else echo renewed; fi";
    assert.equal((await shell.exec(`SECONDS=9999; ${check}`)).stdout, "expired\n");
    const first = await session.exec("SECONDS=9999");
    assert.equal(first.exitCode, 0);
    assert.equal(first.stdout, "");
    const second = await session.exec(check);
    assert.equal(second.exitCode, 0);
    assert.equal(second.stderr, "");
    assert.equal(second.stdout, "expired\n");
    now += 2500;
    assert.equal((await session.exec('echo "$SECONDS"')).stdout, "10001\n");
    assert.equal((await shell.exec('echo "$SECONDS"')).stdout, "0\n");
    await session.exec("SECONDS=7");
    now += 1500;
    assert.equal((await session.exec('echo "$SECONDS"')).stdout, "8\n");
    await session.exec("unset SECONDS; SECONDS=42");
    now += 3000;
    assert.equal((await session.exec('echo "$SECONDS"')).stdout, "42\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("sessions count elapsed time before any SECONDS assignment", async (t) => {
  let now = 20_000_000;
  t.mock.method(Date, "now", () => now);
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  try {
    await session.exec("true");
    now += 3500;
    assert.equal((await session.exec('echo "$SECONDS"')).stdout, "3\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});
