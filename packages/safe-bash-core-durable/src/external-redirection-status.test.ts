import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 outcomes; the test suite never launches a reference shell.
const cases = [
  {"context": "direct", "source": "set -u; x=abc; cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "monitored", "source": "set -u; x=abc; set -m; cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "modifier", "source": "set -u; x=abc; command command cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "function", "source": "set -u; x=abc; f(){ cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }; f", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "subshell", "source": "set -u; x=abc; (cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\")", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "substitution", "source": "set -u; x=abc; capture=$(cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"); printf %s \"$capture\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "pipeline", "source": "set -u; x=abc; : | cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:0 127"},
  {"context": "pipeline-group", "source": "set -u; x=abc; : | { cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "background", "source": "set -u; x=abc; cat <<< \"${missing:?required}\" & wait $!; printf \"STATUS:%s\" \"$?\"", "status": 0, "stdout": "STATUS:127"},
  {"context": "background-group", "source": "set -u; x=abc; { cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; } & wait", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "negated", "source": "set -u; x=abc; ! cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:0:127"},
  {"context": "errexit", "source": "set -u; x=abc; set -e; cat <<< \"${missing:?required}\" || printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "err-trap", "source": "set -u; x=abc; set -E; trap 'printf \"ERR:%s;\" \"$?\"' ERR; cat <<< \"${missing:?required}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "ERR:127;STATUS:127:127"},
  {"context": "here-document", "source": "set -u; x=abc; cat <<EOF\n${missing:?required}\nEOF\nprintf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "direct", "source": "set -u; x=abc; cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "monitored", "source": "set -u; x=abc; set -m; cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "modifier", "source": "set -u; x=abc; command command cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "function", "source": "set -u; x=abc; f(){ cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }; f", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "subshell", "source": "set -u; x=abc; (cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\")", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "substitution", "source": "set -u; x=abc; capture=$(cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"); printf %s \"$capture\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "pipeline", "source": "set -u; x=abc; : | cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:0 127"},
  {"context": "pipeline-group", "source": "set -u; x=abc; : | { cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "background", "source": "set -u; x=abc; cat <<< \"$missing\" & wait $!; printf \"STATUS:%s\" \"$?\"", "status": 0, "stdout": "STATUS:127"},
  {"context": "background-group", "source": "set -u; x=abc; { cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; } & wait", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "negated", "source": "set -u; x=abc; ! cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:0:127"},
  {"context": "errexit", "source": "set -u; x=abc; set -e; cat <<< \"$missing\" || printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "err-trap", "source": "set -u; x=abc; set -E; trap 'printf \"ERR:%s;\" \"$?\"' ERR; cat <<< \"$missing\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "ERR:127;STATUS:127:127"},
  {"context": "here-document", "source": "set -u; x=abc; cat <<EOF\n$missing\nEOF\nprintf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "direct", "source": "set -u; x=abc; cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "monitored", "source": "set -u; x=abc; set -m; cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "modifier", "source": "set -u; x=abc; command command cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "function", "source": "set -u; x=abc; f(){ cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }; f", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "subshell", "source": "set -u; x=abc; (cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\")", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "substitution", "source": "set -u; x=abc; capture=$(cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"); printf %s \"$capture\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "pipeline", "source": "set -u; x=abc; : | cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:0 127"},
  {"context": "pipeline-group", "source": "set -u; x=abc; : | { cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "background", "source": "set -u; x=abc; cat <<< \"${#missing}\" & wait $!; printf \"STATUS:%s\" \"$?\"", "status": 0, "stdout": "STATUS:127"},
  {"context": "background-group", "source": "set -u; x=abc; { cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; } & wait", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "negated", "source": "set -u; x=abc; ! cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:0:127"},
  {"context": "errexit", "source": "set -u; x=abc; set -e; cat <<< \"${#missing}\" || printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "err-trap", "source": "set -u; x=abc; set -E; trap 'printf \"ERR:%s;\" \"$?\"' ERR; cat <<< \"${#missing}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "ERR:127;STATUS:127:127"},
  {"context": "here-document", "source": "set -u; x=abc; cat <<EOF\n${#missing}\nEOF\nprintf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "direct", "source": "set -u; x=abc; cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "monitored", "source": "set -u; x=abc; set -m; cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "modifier", "source": "set -u; x=abc; command command cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "function", "source": "set -u; x=abc; f(){ cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }; f", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "subshell", "source": "set -u; x=abc; (cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\")", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "substitution", "source": "set -u; x=abc; capture=$(cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"); printf %s \"$capture\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "pipeline", "source": "set -u; x=abc; : | cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:0 127"},
  {"context": "pipeline-group", "source": "set -u; x=abc; : | { cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "background", "source": "set -u; x=abc; cat <<< \"${arr[missing]}\" & wait $!; printf \"STATUS:%s\" \"$?\"", "status": 0, "stdout": "STATUS:127"},
  {"context": "background-group", "source": "set -u; x=abc; { cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; } & wait", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "negated", "source": "set -u; x=abc; ! cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:0:127"},
  {"context": "errexit", "source": "set -u; x=abc; set -e; cat <<< \"${arr[missing]}\" || printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "err-trap", "source": "set -u; x=abc; set -E; trap 'printf \"ERR:%s;\" \"$?\"' ERR; cat <<< \"${arr[missing]}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "ERR:127;STATUS:127:127"},
  {"context": "here-document", "source": "set -u; x=abc; cat <<EOF\n${arr[missing]}\nEOF\nprintf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "direct", "source": "set -u; x=abc; cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "monitored", "source": "set -u; x=abc; set -m; cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "modifier", "source": "set -u; x=abc; command command cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "function", "source": "set -u; x=abc; f(){ cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }; f", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "subshell", "source": "set -u; x=abc; (cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\")", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "substitution", "source": "set -u; x=abc; capture=$(cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"); printf %s \"$capture\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "pipeline", "source": "set -u; x=abc; : | cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:0 1"},
  {"context": "pipeline-group", "source": "set -u; x=abc; : | { cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "background", "source": "set -u; x=abc; cat <<< \"$((1/0))\" & wait $!; printf \"STATUS:%s\" \"$?\"", "status": 0, "stdout": "STATUS:1"},
  {"context": "background-group", "source": "set -u; x=abc; { cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; } & wait", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "negated", "source": "set -u; x=abc; ! cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:0:1"},
  {"context": "errexit", "source": "set -u; x=abc; set -e; cat <<< \"$((1/0))\" || printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "err-trap", "source": "set -u; x=abc; set -E; trap 'printf \"ERR:%s;\" \"$?\"' ERR; cat <<< \"$((1/0))\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "ERR:1;STATUS:1:1"},
  {"context": "here-document", "source": "set -u; x=abc; cat <<EOF\n$((1/0))\nEOF\nprintf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "direct", "source": "set -u; x=abc; cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "monitored", "source": "set -u; x=abc; set -m; cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "modifier", "source": "set -u; x=abc; command command cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "function", "source": "set -u; x=abc; f(){ cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }; f", "status": 0, "stdout": "STATUS:127:127"},
  {"context": "subshell", "source": "set -u; x=abc; (cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\")", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "substitution", "source": "set -u; x=abc; capture=$(cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"); printf %s \"$capture\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "pipeline", "source": "set -u; x=abc; : | cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:0 127"},
  {"context": "pipeline-group", "source": "set -u; x=abc; : | { cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; }", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "background", "source": "set -u; x=abc; cat <<< \"${x@z}\" & wait $!; printf \"STATUS:%s\" \"$?\"", "status": 0, "stdout": "STATUS:127"},
  {"context": "background-group", "source": "set -u; x=abc; { cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"; } & wait", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "negated", "source": "set -u; x=abc; ! cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:0:127"},
  {"context": "errexit", "source": "set -u; x=abc; set -e; cat <<< \"${x@z}\" || printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:1:1"},
  {"context": "err-trap", "source": "set -u; x=abc; set -E; trap 'printf \"ERR:%s;\" \"$?\"' ERR; cat <<< \"${x@z}\"; printf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "ERR:127;STATUS:127:127"},
  {"context": "here-document", "source": "set -u; x=abc; cat <<EOF\n${x@z}\nEOF\nprintf \"STATUS:%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"", "status": 0, "stdout": "STATUS:127:127"},
];

for (const fixture of cases) for (const restore of [false, true])
  test(`external redirection failure status: ${fixture.context}: ${fixture.source}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', execute() { calls++; return { exitCode: 0 }; } }]);
    try {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
      assert.ok(execution.result.stderr.length); assert.equal(calls, 0); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  });

test('failed external redirection pauses before cleanup and preserves its selected status on restore', async () => {
  const fs = createMemoryFuseFileSystem(), reached = Promise.withResolvers<void>(); let calls = 0, paused = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', execute() { calls++; return { exitCode: 0 }; } }]);
  const source = 'cat <<< "${missing:?required}"; printf "after:%s" "$?"';
  const execution = new DurableExecution(source, { fs, commands });
  const running = execution.run({ onBoundary(event) {
    if (!paused && event.kind === 'before-unwind') { paused = true; reached.resolve(); return 'pause'; }
  } });
  running.catch(error => reached.reject(error));
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    assert.equal(state.status, 127); assert.equal(state.frames.at(-1).action, 'discard');
    assert.equal(calls, 0); assert.equal(execution.result.stdout.length, 0);
    for (const patch of [{ status: 256 }, { status: 0 }, { interrupt: 'readonly' }, { target: 0 }]) {
      const invalid = JSON.parse(snapshot); Object.assign(invalid.frames.at(-1), patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const prior = JSON.parse(snapshot); prior.version = 296;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(prior), { fs, commands }), /Invalid durable shell snapshot/);
    execution.resume(); assert.equal((await running).exitCode, 0);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    assert.equal((await restored.run()).exitCode, 0);
    for (const result of [execution.result, restored.result]) {
      assert.equal(new TextDecoder().decode(result.stdout), 'after:127');
      assert.equal(new TextDecoder().decode(result.stderr), 'missing: required\n');
    }
    assert.equal(calls, 0);
  } finally {
    if (execution.executionState === 'paused') execution.resume();
    await running; await fs.destroy();
  }
});

for (const expression of ['$missing', '${missing:?required}', '${x@z}'])
  for (const scope of ['process-input', 'process-output', 'process-function'] as const)
    for (const restore of [false, true]) test(`process substitution owns the external redirection failure status: ${scope}, ${expression}, restore=${restore}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const body = `cat <<< "${expression}"; printf "STATUS:%s:%s" "$?" "\${PIPESTATUS[*]}"`;
      const source = 'set -u; x=abc; ' + (scope === 'process-input' ? `cat < <(${body})` : scope === 'process-output' ? `printf seed > >(${body})` : `f(){ ${body}; }; cat < <(f)`);
      const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
        for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
      } }]);
      try {
        let execution = new DurableExecution(source, { fs, commands });
        for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
          await execution.step();
          if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
        }
        assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
        assert.equal(new TextDecoder().decode(execution.result.stdout), 'STATUS:1:1'); assert.ok(execution.result.stderr.length);
        assert.equal(execution.files.size, 0);
      } finally { await fs.destroy(); }
    });
