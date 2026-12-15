import assert from "node:assert/strict";
import { test } from "node:test";
import { runtimeSetup } from "./getopts/runtime/helpers.js";

const first = "set -- -ab; getopts ab x";
const next = 'getopts ab y; echo "$x $y $OPTIND"';

test("sessions resume getopts inside a clustered option", async () => {
  const { shell } = runtimeSetup();
  try {
    const control = await shell.exec(`${first}; ${next}`);
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(control.stdout, "a b 2\n");
    const session = shell.createSession();
    const started = await session.exec(first);
    assert.equal(started.exitCode, 0, started.stderr);
    assert.equal(started.stdout, "");
    const resumed = await session.exec(next);
    assert.equal(resumed.stdout, control.stdout);
    assert.equal(resumed.exitCode, control.exitCode);
    assert.equal(resumed.stderr, control.stderr);
    assert.equal((await session.exec("getopts ab y")).exitCode, 1);
  } finally { await shell.dispose(); }
});

for (const reset of ["OPTIND=1", "unset OPTIND"]) {
  test(`sessions honor explicit getopts reset: ${reset}`, async () => {
    const { shell } = runtimeSetup();
    try {
      const session = shell.createSession();
      await session.exec(first);
      assert.equal((await session.exec(`${reset}; ${next}`)).stdout, "a a 1\n");
      assert.equal((await session.exec(next)).stdout, "a b 2\n");
      await session.exec(reset);
      assert.equal((await session.exec(next)).stdout, "a a 1\n");
    } finally { await shell.dispose(); }
  });
}

test("sessions retain getopts progress with explicit arguments and attached option values", async () => {
  const { shell } = runtimeSetup();
  try {
    const session = shell.createSession();
    await session.exec("getopts ab:c x -abvalue -c");
    const second = await session.exec('getopts ab:c x -abvalue -c; echo "$x $OPTARG $OPTIND"');
    assert.equal(second.stdout, "b value 2\n");
    const third = await session.exec('getopts ab:c x -abvalue -c; echo "$x $OPTIND"');
    assert.equal(third.stdout, "c 3\n");
    assert.equal((await session.exec("getopts ab:c x -abvalue -c")).exitCode, 1);
  } finally { await shell.dispose(); }
});

test("serialized session snapshots resume getopts independently", async () => {
  const { shell } = runtimeSetup();
  try {
    const session = shell.createSession();
    await session.exec(first);
    const snapshot = JSON.parse(JSON.stringify(session.state));
    const restored = shell.createSession(snapshot);
    assert.equal((await restored.exec(next)).stdout, "a b 2\n");
    assert.equal((await shell.exec(next, { state: snapshot })).stdout, "a b 2\n");
    assert.equal((await session.exec(next)).stdout, "a b 2\n");
  } finally { await shell.dispose(); }
});

test("independent shell.exec calls do not retain getopts progress", async () => {
  const { shell } = runtimeSetup();
  try {
    const source = 'getopts ab x -ab; echo "$x $OPTIND"';
    assert.equal((await shell.exec(source)).stdout, "a 1\n");
    assert.equal((await shell.exec(source)).stdout, "a 1\n");
  } finally { await shell.dispose(); }
});
