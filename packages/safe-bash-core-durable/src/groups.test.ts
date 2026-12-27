import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution } from "./index.js";

test("nested group frames survive destruction at every event and share variables", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    calls.push([...context.args]); return { exitCode: 0 };
  } }]);
  const source = 'value=before; { record "$value"; { value=inside; record "$value"; }; }; record "$value"';
  let execution = new DurableExecution(source, { commands, fs });
  const events: string[] = [];
  for (let count = 0; count < 50; count++) {
    const event = await execution.step();
    events.push(event.kind);
    execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    if (event.kind === "finished") break;
  }
  assert.equal(events.at(-1), "finished");
  assert.equal(events.filter(kind => kind === "enter-group").length, 2);
  assert.equal(events.filter(kind => kind === "leave-group").length, 2);
  assert.deepEqual(calls, [["before"], ["inside"], ["inside"]]);
  await fs.destroy();
});

test("group status participates in negation and conditional lists", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: "fail", execute: () => ({ exitCode: 7 }) },
    { name: "record", execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  const execution = new DurableExecution('{ fail; } && record bad || { record good; }; ! { record final; }', { commands, fs });
  assert.equal((await execution.run()).exitCode, 1);
  assert.deepEqual(calls, ["good", "final"]);
  await fs.destroy();
});

test("malformed and unsupported syntax inside groups is rejected before effects", () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  for (const source of ["{ record;", "{ record }", "{ }", "{ record; }; { record <<file; }", "{ record; } record"]) {
    assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
  }
});

test("restore rejects a child script frame belonging to a different group", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = "{ first; }; { second; }";
  const execution = new DurableExecution(source, { commands, fs });
  await execution.step();
  assert.equal((await execution.step()).kind, "enter-group");
  const snapshot = JSON.parse(execution.snapshot());
  snapshot.frames.at(-1).script = 2;
  assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /snapshot/i);
  await fs.destroy();
});

test("syntax depth limits and cumulative command limits apply to groups", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "work", execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "{ { work; }; }";
  assert.throws(() => new DurableExecution(source, { commands, fs, limits: { maxSyntaxDepth: 1 } }), /depth limit/i);
  let execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 2, maxSyntaxDepth: 2 } });
  for (let count = 0; count < 4; count++) await execution.step();
  const checkpoint = execution.snapshot();
  assert.throws(() => DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxSyntaxDepth: 1 } }), /depth limit/i);
  execution = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxCommands: 20 } });
  await assert.rejects(execution.run(), /command limit/i);
  assert.equal(calls, 0);
  await fs.destroy();
});
