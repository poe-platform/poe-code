import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { basicCommands } from "../../../../src/commands/basic.js";
import { predicateCommands } from "../../../../src/commands/predicates.js";
import { sleepCommands } from "../../../../src/commands/sleep/index.js";
import { Shell } from "../../../../src/shell/shell.js";

const reference: { cases: { name: string; source: string; stdout: string; stderr: string; exitCode: number }[] } =
  JSON.parse(readFileSync(new URL("./disown-reference.json", import.meta.url), "utf8"));

for (const recorded of reference.cases) test(`recorded Bash disown: ${recorded.name}`, { timeout: 5000 }, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true, env: { LC_ALL: "C" } }).use(sleepCommands());
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...predicateCommands()]) shell.register(command);
  const result = await shell.exec(recorded.source);
  assert.equal(result.stdout, recorded.stdout);
  assert.equal(result.stderr, recorded.stderr);
  assert.equal(result.exitCode, recorded.exitCode);
});

test("disowned numeric waits return immediately across session turns and survive completion", { timeout: 5000 }, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
  for (const command of [...basicCommands(), ...predicateCommands()]) shell.register(command);
  const session = shell.createSession();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  shell.register({ name: "hold", async execute() { await gate; return { exitCode: 7 }; } });
  context.after(async () => { release(); await shell.dispose(); });
  await session.exec("hold & p=$!; disown");
  const result = await session.exec('jobs -p; wait "$p"');
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  const missing = await session.exec("wait %1");
  assert.equal(missing.exitCode, 127);
  assert.match(missing.stderr, /no such job/u);
  const nested = await session.exec('(wait "$p")');
  assert.equal(nested.exitCode, 127);
  assert.match(nested.stderr, /is not a child/u);
  release();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal((await session.exec('wait "$p"')).exitCode, 0);
  assert.equal((await session.exec('wait; wait "$p"')).exitCode, 127);
});

test("disowned PID history evicts old entries without retaining job quota", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true,
    limits: { maxBackgroundJobs: 1 } });
  for (const command of [...basicCommands(), ...predicateCommands()]) shell.register(command);
  const session = shell.createSession();
  context.after(() => shell.dispose());
  shell.register({ name: "checkpoint", async execute() {
    await new Promise<void>(resolve => setImmediate(resolve));
    return { exitCode: 0 };
  } });
  const result = await session.exec('for i in {1..4097}; do : & disown; checkpoint; done; jobs -p; wait "$!"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal((await session.exec("wait 1001")).exitCode, 127);
  assert.equal((await session.exec("wait 1002")).exitCode, 0);
});
