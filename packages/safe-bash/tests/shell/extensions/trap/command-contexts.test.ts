import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { basicCommands } from "../../../../src/commands/basic.js";
import { commandRuntimeIdentity } from "../../../../src/contracts/command.js";

test("EXIT-only loops create a bounded number of composite signals and run EXIT once", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const composites = context.mock.method(AbortSignal, "any");
  const counts: number[] = [];
  for (const iterations of [10, 100]) {
    composites.mock.resetCalls();
    const result = await shell.exec(`trap 'echo cleanup:$x' EXIT; for i in {1..${iterations}}; do (( x += 1 )); done`);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`cleanup:${iterations}\n`, "", 0]);
    counts.push(composites.mock.callCount());
  }
  assert.equal(counts[1], counts[0], `composite signals grew with iterations: ${counts}`);
  assert.ok(counts[0]! < 20, `too many composite signals: ${counts[0]}`);
});

test("an EXIT-only script can install and remove DEBUG during execution", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`
    trap 'echo cleanup:$x' EXIT
    for i in 1 2 3; do
      if (( i == 2 )); then trap 'trap - DEBUG; echo debug:$x' DEBUG; fi
      (( x += 1 ))
    done
  `);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["debug:1\ncleanup:3\n", "", 0]);
});

test("EXIT-only traps preserve other extension command callbacks", async context => {
  const commands: string[] = [];
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [{
    name: "observer", runtimeIdentity: commandRuntimeIdentity,
    create: () => ({ builtins: [], event(event, invocation) {
      if (event === "command") commands.push(invocation.command);
    } }),
  }] });
  context.after(() => shell.dispose());
  const result = await shell.exec("trap ':' EXIT; for i in 1 2 3; do (( x += 1 )); done");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(commands.filter(command => command.includes("x += 1")).length, 3);
  assert.equal(commands.filter(command => command === ":").length, 1);
});

test("cancellation with only EXIT installed preserves the reason and suppresses cleanup", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = new Error("cancel EXIT-only script");
  let cleanups = 0;
  shell.register({ name: "cleanup", execute() { cleanups++; return { exitCode: 0 }; } });
  shell.register({ name: "cancel", execute() { controller.abort(reason); return { exitCode: 0 }; } });
  await assert.rejects(shell.exec("trap cleanup EXIT; (( x += 1 )); cancel; (( x += 1 ))", {
    signal: controller.signal,
  }), error => error === reason);
  assert.equal(cleanups, 0);
});
