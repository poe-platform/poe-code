import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

const setup = "echo 'echo selected' >/job; chmod +x /job; hash -p /job job";
const lookup = "command -v job; echo $?";

test("sessions retain command mappings and serialized snapshots independently", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PATH: "/bin" } }).use(agentCommands());
  try {
    const control = await shell.exec(`${setup}; ${lookup}`);
    assert.equal(control.stdout, "/job\n0\n");
    const session = shell.createSession();
    assert.equal((await session.exec(setup)).exitCode, 0);
    const snapshot = JSON.parse(JSON.stringify(session.state));
    const restored = shell.createSession(snapshot);
    const result = await session.exec(lookup);
    assert.equal(result.stdout, control.stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal((await session.exec("job")).stdout, "selected\n");
    await session.exec("hash -r");
    assert.equal((await restored.exec(lookup)).stdout, control.stdout);
    assert.equal((await shell.exec(lookup, { state: snapshot })).stdout, control.stdout);
    assert.equal((await shell.exec(lookup)).stdout, "1\n");
    assert.equal((await shell.createSession().exec(lookup)).stdout, "1\n");
  } finally { await shell.dispose(); }
});

for (const reset of ["hash -r", "PATH=$PATH", "PATH=/other", "unset PATH"]) {
  test(`sessions retain hash invalidation after ${reset}`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PATH: "/bin" } }).use(agentCommands());
    try {
      const session = shell.createSession();
      await session.exec(setup);
      assert.equal((await session.exec(lookup)).stdout, "/job\n0\n");
      assert.equal((await session.exec(reset)).exitCode, 0);
      assert.equal((await session.exec(lookup)).stdout, "1\n");
    } finally { await shell.dispose(); }
  });
}

test("explicit PATH overrides invalidate restored command mappings", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PATH: "/bin" } }).use(agentCommands());
  try {
    const session = shell.createSession();
    await session.exec(setup);
    assert.equal((await session.exec(lookup, { env: { PATH: "/other" } })).stdout, "1\n");
    assert.equal((await session.exec(lookup)).stdout, "1\n");
  } finally { await shell.dispose(); }
});
