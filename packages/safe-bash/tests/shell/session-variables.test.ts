import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

test("captured sessions preserve unset defaults and removed export attributes", async () => {
  const shell = new Shell({
    fs: createMemoryFuseFileSystem(),
    env: { DEFAULT: "old", HOME: "/", LC_ALL: "C" },
  }).use(agentCommands());
  const session = shell.createSession();
  try {
    const unset = "unset DEFAULT HOME IFS PS4 OPTERR; export -n LC_ALL";
    const check = 'echo "${DEFAULT-missing}:${HOME-missing}:${IFS-missing}:${PS4-missing}:${OPTERR-missing}"';
    const control = await shell.exec(`${unset}; ${check}`);
    assert.equal(control.stdout, "missing:missing:missing:missing:missing\n");
    assert.equal(control.exitCode, 0);
    assert.equal((await session.exec(unset)).exitCode, 0);
    const snapshot = JSON.parse(JSON.stringify(session.state));
    for (const result of [await session.exec(check), await shell.exec(check, { state: snapshot })]) {
      assert.equal(result.stdout, control.stdout);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
    assert.ok(!session.state?.exported?.includes("LC_ALL"));
    assert.ok(!session.state?.exported?.includes("DEFAULT"));
    assert.equal((await session.exec('DEFAULT=new; echo "$DEFAULT"')).stdout, "new\n");
    assert.ok(!session.state?.exported?.includes("DEFAULT"));
    assert.equal((await shell.exec('echo "$DEFAULT:$HOME"')).stdout, "old:/\n");
    assert.equal((await shell.exec(check, { state: snapshot, env: { DEFAULT: "override" } })).stdout,
      "override:missing:missing:missing:missing\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("partial session inputs retain initialized and configured defaults", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { DEFAULT: "old" } }).use(agentCommands());
  try {
    const result = await shell.exec('echo "$DEFAULT:$ADDED:${IFS+set}:$OPTERR"', {
      state: { cwd: "/", variables: { ADDED: "new" }, exported: ["ADDED"] },
    });
    assert.equal(result.stdout, "old:new:set:1\n");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
  } finally {
    await shell.dispose();
  }
});
