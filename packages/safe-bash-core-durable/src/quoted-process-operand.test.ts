import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded GNU Bash 5.2 outputs; no native shell runs in these tests.
const cases = [
  {"source": "printf %s \"<(printf effect >&2)\"", "stdout": "<(printf effect >&2)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf effect >&2)}\"", "stdout": "<(printf effect 1>&2)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf a;printf b)}\"", "stdout": "<(printf a; printf b)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<( printf a )}\"", "stdout": "<(printf a)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf a && printf b)}\"", "stdout": "<(printf a && printf b)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf a)$(printf z)}\"", "stdout": "<(printf a)z", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-x<(printf a >foo)y}\"", "stdout": "x<(printf a > foo)y", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-''<(printf a)''}\"", "stdout": "''<(printf a)''", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:- >( printf a )}\"", "stdout": " >(printf a)", "stderr": "", "status": 0},
  {"source": "x=VALUE; printf %s \"${missing:-<(printf '$x')}\"", "stdout": "<(printf 'VALUE')", "stderr": "", "status": 0},
  {"source": "x=VALUE; printf %s \"${missing:-<(printf \"$x\")}\"", "stdout": "<(printf VALUE)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf $(printf effect >&2; printf VALUE))}\"", "stdout": "<(printf VALUE)", "stderr": "effect", "status": 0},
  {"source": "printf %s \"${missing:-<(printf \"$(printf effect >&2; printf VALUE)\")}\"", "stdout": "<(printf VALUE)", "stderr": "effect", "status": 0},
  {"source": "printf %s \"${missing:-<(printf `printf VALUE`)}\"", "stdout": "<(printf VALUE)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf $((1+1)))}\"", "stdout": "<(printf 2)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-\\<( printf a )}\"", "stdout": "\\<( printf a )", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-\"<( printf a )\"}\"", "stdout": "<( printf a )", "stderr": "", "status": 0},
  {"source": "printf %s ${missing:-\"<( printf a )\"}", "stdout": "<( printf a )", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:+<( printf a )}\"", "stdout": "", "stderr": "", "status": 0},
  {"source": "x=abc; printf %s \"${x#<( printf a )}\"", "stdout": "abc", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:=<( printf a )}\"; printf :%s \"$missing\"", "stdout": "<(printf a):<(printf a)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:?<( printf a )}\"", "stdout": "", "stderr": "missing: /dev/fd/63\n", "status": 127},
  {"source": "printf %s \"${missing:-<(printf a)}\"", "stdout": "<(printf a)", "stderr": "", "status": 0},
  {"source": "printf %s ${missing:-<(printf a)}", "stdout": "/dev/fd/63", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<({ printf a; })}\"", "stdout": "<({ printf a; })", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(if true; then printf a; fi)}\"", "stdout": "<(if true; then\n    printf a;\nfi)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(case x in x) printf a;; esac)}\"", "stdout": "<(case x in \n    x)\n        printf a\n    ;;\nesac)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf ${other:-z})}\"", "stdout": "<(printf z)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf <( printf a ))}\"", "stdout": "<(printf <(printf a))", "stderr": "", "status": 0},
  {"source": "x=\"${missing:-<( printf a )}\"; printf %s \"$x\"", "stdout": "<(printf a)", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf \"}\")}\"", "stdout": "<(printf })", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf '{x}')}\"", "stdout": "<(printf '{x}')", "stderr": "", "status": 0},
  {"source": "printf %s \"${missing:-<(printf a\nprintf %s $LINENO)}\"", "stdout": "<(printf a\nprintf %s 1)", "stderr": "", "status": 0},
  {"source": "i=0; declare -A a; a[\"${missing:-<(printf <( printf ${v:-z} ))}\"]=VALUE; printf %s \"${a[@]}\"", "stdout": "VALUE", "stderr": "", "status": 0},
  {"source": "i=0; declare -A a; a[\"${missing:-<(printf \"$(printf effect >&2; printf VALUE)\")}\"]=VALUE; printf %s \"${a[@]}\"", "stdout": "VALUE", "stderr": "effect", "status": 0},
  {"source": "i=0; declare -A a; a[\"${missing:-<(printf \"a\\\nb\")}\"]=VALUE; printf %s \"${a[@]}\"", "stdout": "VALUE", "stderr": "", "status": 0},
  {"source": "i=0; declare -A a; a[\"${missing:-<(if true; then printf a; else printf b; fi)}\"]=VALUE; printf %s \"${a[@]}\"", "stdout": "VALUE", "stderr": "", "status": 0},
  {"source": "i=0; declare -A a; a[\"${missing:-<(for x in a b; do printf %s \"$x\"; done)}\"]=VALUE; printf %s \"${a[@]}\"", "stdout": "VALUE", "stderr": "", "status": 0},
  {"source": "i=0; declare -A a; a[\"${missing:-<(printf \"${v:-<( printf x )}\")}\"]=VALUE; printf %s \"${a[@]}\"", "stdout": "VALUE", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'}'}\"", "stdout": "'}'", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'x}y'}\"", "stdout": "'x}y'", "stderr": "", "status": 0},
  {"source": "x=VALUE; printf %s \"${v:-'$x'}\"", "stdout": "'VALUE'", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'$(printf effect >&2; printf VALUE)'}\"", "stdout": "'VALUE'", "stderr": "effect", "status": 0},
  {"source": "printf %s \"${v:-'\"x\"'}\"", "stdout": "'x'", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'${other:-x}'}\"", "stdout": "'x'", "stderr": "", "status": 0},
  {"source": "printf %s \"${v:-'}$(printf effect >&2)'}\"", "stdout": "'}'", "stderr": "effect", "status": 0},
  {"source": "i=0; present=YES; printf %s \"${missing:-<(printf ${v:-'}'})}\"; printf \":%s:%s\" \"$i\" \"$LINENO\"", "stdout": "<(printf '}'):0:1", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`quoted parameter process syntax retains literal expansion ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let steps = 0; steps < 1000 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
for (const source of ['printf %s "${missing:-<(if )}"', 'present=yes; printf %s "${present:-<(if )}"']) test(`invalid quoted process syntax rejects before fallback selection: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try { assert.throws(() => new DurableExecution(source, { fs, commands }), SyntaxError); }
  finally { await fs.destroy(); }
});

for (const selected of [false, true]) for (const bytes of [false, true]) test(`quoted process bodies expand nested effects once, selected=${selected}, bytes=${bytes}`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', async execute(context) {
    const name = context.args[0]!; calls.push(name);
    if (name === 'child') await context.stdout.write(Uint8Array.of(bytes ? 255 : 88));
    return { exitCode: 0 };
  } }]);
  const text = `${selected ? '' : 'missing=selected; '}record before; printf %s "\${missing:-<(record never X $(record child))}"; record after`;
  const source = bytes ? Uint8Array.from(new TextEncoder().encode(text).map(byte => byte === 88 ? 254 : byte)) : text;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let steps = 0; steps < 300 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      assert.notEqual(event.kind, 'before-process-substitution');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(calls, selected ? ['before', 'child', 'after'] : ['before', 'after']);
    const expected = selected ? Uint8Array.from(new TextEncoder().encode('<(record never X Y)').map(byte => byte === 88 ? bytes ? 254 : 88 : byte === 89 ? bytes ? 255 : 88 : byte)) : new TextEncoder().encode('selected');
    assert.deepEqual(execution.result.stdout, expected); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('quoted process parsing obeys syntax depth and restored command budgets', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute() { effects++; return { exitCode: 0 }; } }]);
  const source = 'effect; : "${missing:-<(effect $(effect))}"';
  try {
    assert.throws(() => new DurableExecution(source, { fs, commands, limits: { maxSyntaxDepth: 1 } }), /depth limit/i);
    assert.equal(effects, 0);
    let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 1 } });
    await assert.rejects(async () => {
      for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
      }
    }, /command limit/i);
    assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test('a quoted body can recover before its nested effect after host cancellation', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('host cancelled');
  let effects = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'effect', async execute(context) {
    effects++; await context.stdout.write(new TextEncoder().encode('value')); return { exitCode: 0 };
  } }]);
  const source = 'printf %s "${missing:-<(never $(effect))}"';
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    let reached = false;
    for (let steps = 0; steps < 100; steps++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'effect') { reached = true; break; }
    }
    assert.equal(reached, true); assert.equal(effects, 0);
    const snapshot = execution.snapshot(), previous = JSON.parse(snapshot); previous.version = 308;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(previous), { fs, commands }), /snapshot/i);
    controller.abort(reason); await assert.rejects(execution.step(), error => error === reason);
    assert.equal(effects, 0);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    await restored.run();
    assert.equal(restored.result.exitCode, 0); assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(restored.result.stdout), '<(never value)');
    assert.deepEqual(JSON.parse(restored.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
