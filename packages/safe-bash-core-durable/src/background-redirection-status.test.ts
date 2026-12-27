import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 outcomes; reference processes are not run by the tests.
const cases = [
  {"context": "or", "source": "set -u; x=abc; TIMEFORMAT=; cat <<< \"$missing\" || printf \"OR:%s\" \"$?\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "OR:1WAIT:0"},
  {"context": "and", "source": "set -u; x=abc; TIMEFORMAT=; cat <<< \"$missing\" && : & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "function-or", "source": "set -u; x=abc; TIMEFORMAT=; f(){ cat <<< \"$missing\" || printf \"OR:%s\" \"$?\"; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "OR:127WAIT:0"},
  {"context": "function-and", "source": "set -u; x=abc; TIMEFORMAT=; f(){ cat <<< \"$missing\" && :; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:127"},
  {"context": "negated", "source": "set -u; x=abc; TIMEFORMAT=; ! cat <<< \"$missing\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:127"},
  {"context": "function-negated", "source": "set -u; x=abc; TIMEFORMAT=; f(){ ! cat <<< \"$missing\"; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:0"},
  {"context": "timed", "source": "set -u; x=abc; TIMEFORMAT=; time cat <<< \"$missing\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "monitored-or", "source": "set -u; x=abc; TIMEFORMAT=; set -m; cat <<< \"$missing\" || printf \"OR:%s\" \"$?\"", "status": 0, "stdout": "OR:127"},
  {"context": "or", "source": "set -u; x=abc; TIMEFORMAT=; cat <<< \"${missing:?required}\" || printf \"OR:%s\" \"$?\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "OR:1WAIT:0"},
  {"context": "and", "source": "set -u; x=abc; TIMEFORMAT=; cat <<< \"${missing:?required}\" && : & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "function-or", "source": "set -u; x=abc; TIMEFORMAT=; f(){ cat <<< \"${missing:?required}\" || printf \"OR:%s\" \"$?\"; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "OR:127WAIT:0"},
  {"context": "function-and", "source": "set -u; x=abc; TIMEFORMAT=; f(){ cat <<< \"${missing:?required}\" && :; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:127"},
  {"context": "negated", "source": "set -u; x=abc; TIMEFORMAT=; ! cat <<< \"${missing:?required}\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:127"},
  {"context": "function-negated", "source": "set -u; x=abc; TIMEFORMAT=; f(){ ! cat <<< \"${missing:?required}\"; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:0"},
  {"context": "timed", "source": "set -u; x=abc; TIMEFORMAT=; time cat <<< \"${missing:?required}\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "monitored-or", "source": "set -u; x=abc; TIMEFORMAT=; set -m; cat <<< \"${missing:?required}\" || printf \"OR:%s\" \"$?\"", "status": 0, "stdout": "OR:127"},
  {"context": "or", "source": "set -u; x=abc; TIMEFORMAT=; cat <<< \"${x@z}\" || printf \"OR:%s\" \"$?\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "OR:1WAIT:0"},
  {"context": "and", "source": "set -u; x=abc; TIMEFORMAT=; cat <<< \"${x@z}\" && : & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "function-or", "source": "set -u; x=abc; TIMEFORMAT=; f(){ cat <<< \"${x@z}\" || printf \"OR:%s\" \"$?\"; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "OR:127WAIT:0"},
  {"context": "function-and", "source": "set -u; x=abc; TIMEFORMAT=; f(){ cat <<< \"${x@z}\" && :; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:127"},
  {"context": "negated", "source": "set -u; x=abc; TIMEFORMAT=; ! cat <<< \"${x@z}\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:127"},
  {"context": "function-negated", "source": "set -u; x=abc; TIMEFORMAT=; f(){ ! cat <<< \"${x@z}\"; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:0"},
  {"context": "timed", "source": "set -u; x=abc; TIMEFORMAT=; time cat <<< \"${x@z}\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "monitored-or", "source": "set -u; x=abc; TIMEFORMAT=; set -m; cat <<< \"${x@z}\" || printf \"OR:%s\" \"$?\"", "status": 0, "stdout": "OR:127"},
  {"context": "or", "source": "set -u; x=abc; TIMEFORMAT=; cat <<< \"$((1/0))\" || printf \"OR:%s\" \"$?\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "OR:1WAIT:0"},
  {"context": "and", "source": "set -u; x=abc; TIMEFORMAT=; cat <<< \"$((1/0))\" && : & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "function-or", "source": "set -u; x=abc; TIMEFORMAT=; f(){ cat <<< \"$((1/0))\" || printf \"OR:%s\" \"$?\"; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "OR:1WAIT:0"},
  {"context": "function-and", "source": "set -u; x=abc; TIMEFORMAT=; f(){ cat <<< \"$((1/0))\" && :; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "negated", "source": "set -u; x=abc; TIMEFORMAT=; ! cat <<< \"$((1/0))\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "function-negated", "source": "set -u; x=abc; TIMEFORMAT=; f(){ ! cat <<< \"$((1/0))\"; }; f & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:0"},
  {"context": "timed", "source": "set -u; x=abc; TIMEFORMAT=; time cat <<< \"$((1/0))\" & child=$!; wait \"$child\"; printf \"WAIT:%s\" \"$?\"", "status": 0, "stdout": "WAIT:1"},
  {"context": "monitored-or", "source": "set -u; x=abc; TIMEFORMAT=; set -m; cat <<< \"$((1/0))\" || printf \"OR:%s\" \"$?\"", "status": 0, "stdout": "OR:1"},
];

for (const fixture of cases) for (const restore of [false, true])
  test(`background redirection failure: ${fixture.context}: ${fixture.source}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', execute() { calls++; return { exitCode: 0 }; } }]);
    try {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
      assert.ok(execution.result.stderr.length); assert.equal(calls, 0); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  });

test('background failure checkpoints validate each retained external scope', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'cat', execute() { calls++; return { exitCode: 0 }; } }]);
  const source = 'set -u; cat <<< "$missing" || : & wait';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let task: string | undefined;
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-unwind') { task = event.task; break; }
    }
    assert.ok(task && task !== '0');
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const index = state.tasks[task].frames.findIndex((frame: { kind: string; externalRedirection?: boolean }) => frame.kind === 'subshell' && frame.externalRedirection);
    assert.ok(index >= 0);
    for (const offset of [0, 1]) {
      const invalid = JSON.parse(snapshot), frames = invalid.tasks[task].frames;
      frames.splice(index + offset, 0, structuredClone(frames[index]));
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    assert.equal((await restored.run()).exitCode, 0); assert.equal(calls, 0);
    assert.equal(new TextDecoder().decode(restored.result.stderr), 'missing: unbound variable\n');
  } finally { await fs.destroy(); }
});
