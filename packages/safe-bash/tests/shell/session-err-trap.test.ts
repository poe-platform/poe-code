import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const backgroundJobs of [false, true]) {
  test(`live sessions retain ERR handlers (backgroundJobs=${backgroundJobs})`, async t => {
    const { shell } = setup({ backgroundJobs });
    const session = shell.createSession();
    t.after(() => shell.dispose());
    const install = "trap 'say rollback; exit 12' ERR";
    const job = "status 1; say published";
    const control = await shell.exec(`${install}\n${job}`);
    assert.deepEqual([control.stdout, control.stderr, control.exitCode], ["rollback\n", "", 12]);

    const configured = await session.exec(install);
    assert.deepEqual([configured.stdout, configured.stderr, configured.exitCode], ["", "", 0]);
    const idle = await session.exec(":");
    assert.equal(idle.exitCode, 0, idle.stderr);
    for (let turn = 0; turn < 2; turn++) {
      const result = await session.exec(job);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["rollback\n", "", 12]);
    }
  });

  test(`live sessions remove and replace ERR handlers (backgroundJobs=${backgroundJobs})`, async t => {
    const { shell } = setup({ backgroundJobs });
    const session = shell.createSession();
    t.after(() => shell.dispose());
    assert.equal((await session.exec("trap 'say old' ERR")).exitCode, 0);
    assert.equal((await session.exec("trap 'say replacement' ERR")).exitCode, 0);
    const replaced = await session.exec("status 1; say after");
    assert.deepEqual([replaced.stdout, replaced.stderr, replaced.exitCode], ["replacement\nafter\n", "", 0]);

    assert.equal((await session.exec("trap '' ERR")).exitCode, 0);
    const ignored = await session.exec("trap -p ERR; status 1; say after");
    assert.deepEqual([ignored.stdout, ignored.stderr, ignored.exitCode], ["trap -- '' ERR\nafter\n", "", 0]);
    assert.equal((await session.exec("trap 'say removed' ERR")).exitCode, 0);
    assert.equal((await session.exec("trap - ERR")).exitCode, 0);
    const removed = await session.exec("trap -p ERR; status 1; say published");
    assert.deepEqual([removed.stdout, removed.stderr, removed.exitCode], ["published\n", "", 0]);
  });

  test(`live session ERR handlers stay isolated (backgroundJobs=${backgroundJobs})`, async t => {
    const { shell } = setup({ backgroundJobs });
    const session = shell.createSession();
    const independent = shell.createSession();
    t.after(() => shell.dispose());
    assert.equal((await session.exec("trap 'say rollback' ERR")).exitCode, 0);
    assert.equal((await session.exec("(trap 'say child' ERR)")).exitCode, 0);
    const retained = await session.exec("status 1; say after");
    assert.deepEqual([retained.stdout, retained.stderr, retained.exitCode], ["rollback\nafter\n", "", 0]);
    for (const result of [await independent.exec("status 1; say published"), await shell.exec("status 1; say published")]) {
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["published\n", "", 0]);
    }
  });
}
