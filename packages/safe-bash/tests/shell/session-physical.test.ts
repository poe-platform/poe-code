import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseFile, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, standardCommands } from "../../src/index.js";
import type { ShellSessionState } from "../../src/index.js";

for (const serialized of [false, true]) {
  for (const physical of [false, true]) {
    test(`snapshots retain physical traversal (physical=${physical}, serialized=${serialized})`, async t => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/work/real/sub", { recursive: true });
      await symlinkFusePath(fs, "real/sub", "/work/link");
      const shell = new Shell({ fs, cwd: "/work" }).use(standardCommands());
      t.after(() => shell.dispose());
      const setting = physical ? "set -P" : "set -P; set +P";
      const followup = 'cd link; cd ..; echo changed >record; echo "$PWD/record"';
      const expected = physical ? "/work/real/record" : "/work/record";
      const control = await shell.exec(`${setting}; ${followup}`);
      assert.deepEqual([control.exitCode, control.stderr, control.stdout], [0, "", `${expected}\n`]);
      await shell.exec(`echo untouched >${expected}`);

      let state: ShellSessionState | undefined;
      const started = await shell.exec(setting, { onState(snapshot) { state = snapshot; } });
      assert.equal(started.exitCode, 0, started.stderr);
      assert.ok(state);
      const resumed = await shell.exec(followup, { state: serialized ? JSON.parse(JSON.stringify(state)) : state });
      assert.deepEqual([resumed.exitCode, resumed.stderr, resumed.stdout], [0, "", `${expected}\n`]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, expected)), "changed\n");
      await assert.rejects(readFuseFile(fs, physical ? "/work/record" : "/work/real/record"), { code: "ENOENT" });
    });
  }
}

test("sessions keep physical traversal separate from the saved directory and allow set +P", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/real/sub", { recursive: true });
  await symlinkFusePath(fs, "real/sub", "/work/link");
  const shell = new Shell({ fs, cwd: "/work" }).use(standardCommands());
  t.after(() => shell.dispose());
  const session = shell.createSession();
  const entered = await session.exec("cd link; set -P");
  assert.equal(entered.exitCode, 0, entered.stderr);
  assert.equal(session.state?.cwd, "/work/link");
  assert.equal(session.state?.physicalCwd, "/work/real/sub");
  const parent = await session.exec('cd ..; echo "$PWD"');
  assert.deepEqual([parent.exitCode, parent.stderr, parent.stdout], [0, "", "/work/real\n"]);
  const disabled = await session.exec("cd /work; set +P; cd link");
  assert.equal(disabled.exitCode, 0, disabled.stderr);
  assert.equal(session.state?.physicalCwd, "/work/real/sub");
  const logical = await session.exec('cd ..; echo "$PWD"');
  assert.deepEqual([logical.exitCode, logical.stderr, logical.stdout], [0, "", "/work\n"]);
});
