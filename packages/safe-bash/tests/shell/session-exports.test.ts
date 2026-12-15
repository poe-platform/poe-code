import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

test("sessions preserve removal of constructor environment exports", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { DEFAULT: "old" } }).use(agentCommands());
  const session = shell.createSession();
  try {
    const first = "X=hello; export -n DEFAULT; DEFAULT=new";
    const next = 'bash -c \'echo "${DEFAULT-missing}"\'';
    const control = await shell.exec(`${first}; ${next}`);
    assert.equal(control.exitCode, 0);
    assert.equal(control.stderr, "");
    assert.equal(control.stdout, "missing\n");

    const started = await session.exec(first);
    assert.equal(started.exitCode, 0);
    assert.equal(started.stderr, "");
    assert.equal(started.stdout, "");
    assert.equal(session.state?.variables?.DEFAULT, "new");
    assert.equal(session.state?.exported?.includes("DEFAULT"), false);
    const resumed = await session.exec(next);
    assert.equal(resumed.stdout, control.stdout);
    assert.equal(resumed.exitCode, control.exitCode);
    assert.equal(resumed.stderr, control.stderr);
    assert.equal((await session.exec('echo "$DEFAULT:$X"')).stdout, "new:hello\n");
    assert.equal((await shell.exec(next)).stdout, "old\n");

    const overridden = await session.exec(next, { env: { DEFAULT: "override" } });
    assert.equal(overridden.exitCode, 0);
    assert.equal(overridden.stderr, "");
    assert.equal(overridden.stdout, "override\n");
    assert.equal((await session.exec(next)).stdout, "override\n");
    assert.equal((await shell.exec(next)).stdout, "old\n");
  } finally { await shell.dispose(); }
});

test("restoring an empty export list still exports explicit environment overrides", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { DEFAULT: "old" } }).use(agentCommands());
  try {
    const session = shell.createSession({ cwd: "/", exported: [] });
    const next = 'bash -c \'echo "${DEFAULT-missing}:${ADDED-missing}"\'';
    assert.equal((await session.exec(next)).stdout, "missing:missing\n");
    const result = await session.exec(next, { env: { ADDED: "new" } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "missing:new\n");
  } finally { await shell.dispose(); }
});

test("partial session snapshots retain constructor exports when exports are unspecified", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { DEFAULT: "old" } }).use(agentCommands());
  try {
    const session = shell.createSession({ cwd: "/", variables: { DEFAULT: "restored" } });
    const result = await session.exec('bash -c \'echo "$DEFAULT"\'');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "restored\n");
  } finally { await shell.dispose(); }
});
