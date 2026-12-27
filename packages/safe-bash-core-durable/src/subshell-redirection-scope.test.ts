import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash 5.2 results; native reference commands are not run in tests.
const cases = [
  {
    "source": "( : ) >${x:=/dev/null}; printf \"x:%s\\n\" \"${x-unset}\"",
    "output": "x:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "( : ) 2>/dev/null >${x:=/nonexistent-parent-dir/out}; printf \"x:%s status:%s\\n\" \"${x-unset}\" \"$?\"",
    "output": "x:unset status:1\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "( : ) <<<${x:=side}; printf \"x:%s\\n\" \"${x-unset}\"",
    "output": "x:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "( : ) 3>&${x:=1}; printf \"x:%s\\n\" \"${x-unset}\"",
    "output": "x:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "f() ( : ) <<<${x:=side}; f; printf \"x:%s\\n\" \"${x-unset}\"",
    "output": "x:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "{ :; } <<<${x:=side}; printf \"x:%s\\n\" \"${x-unset}\"",
    "output": "x:side\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=parent; ( printf \"inside:%s\\n\" \"$x\" ) <<<${x:=side}; printf \"x:%s\\n\" \"$x\"",
    "output": "inside:parent\nx:parent\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "! ( : ) <<<${x:=side}; printf \"x:%s status:%s\\n\" \"${x-unset}\" \"$?\"",
    "output": "x:unset status:1\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "out=before; ( : ) <<<${out:=side}; printf \"%s\\n\" \"$out\"",
    "output": "before\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "x=parent; ( : ) <<<${x:=$(printf side)}; printf \"%s\\n\" \"$x\"",
    "output": "parent\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "trap 'printf \"exit:%s\\n\" \"${x-unset}\"' EXIT; ( : ) <<<${x:=side}; printf \"parent:%s\\n\" \"${x-unset}\"",
    "output": "parent:unset\nexit:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "( read value; printf \"inside:%s:%s\\n\" \"$x\" \"$value\" ) <<<${x:=side}; printf \"parent:%s:%s\\n\" \"${x-unset}\" \"${value-unset}\"",
    "output": "inside:side:side\nparent:unset:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "i=0; ( printf \"inside:%s\\n\" \"$i\" ) <<<$((i++)); printf \"parent:%s\\n\" \"$i\"",
    "output": "inside:1\nparent:0\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(zero); ( printf \"inside:%s\\n\" \"${a[1]}\" ) <<<${a[1]:=one}; printf \"parent:%s\\n\" \"${a[1]-unset}\"",
    "output": "inside:one\nparent:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "( printf \"inside:%s\\n\" \"$fd\" ) {fd}>/dev/null; printf \"parent:%s\\n\" \"${fd-unset}\"",
    "output": "inside:10\nparent:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "f(){ local x=; ( printf \"inside:%s\\n\" \"$x\" ) <<<${x:=side}; printf \"local:%s\\n\" \"$x\"; }; f; printf \"parent:%s\\n\" \"${x-unset}\"",
    "output": "inside:side\nlocal:\nparent:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "f() ( read value; printf \"inside:%s:%s\\n\" \"$x\" \"$value\" ) <<<${x:=side}; f; printf \"parent:%s:%s\\n\" \"${x-unset}\" \"${value-unset}\"",
    "output": "inside:side:side\nparent:unset:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "f() ( : ); f <<<${x:=call}; printf \"parent:%s\\n\" \"${x-unset}\"",
    "output": "parent:call\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "( ( : ) <<<${x:=nested}; printf \"outer:%s\\n\" \"${x-unset}\" ) <<<${y:=outer}; printf \"parent:%s:%s\\n\" \"${x-unset}\" \"${y-unset}\"",
    "output": "outer:unset\nparent:unset:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "( printf \"inside:%s\\n\" \"$x\" ) <<<${x:=side} | read value; printf \"parent:%s\\n\" \"${x-unset}\"",
    "output": "parent:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "( : ) <<<${x:=side} & wait; printf \"parent:%s\\n\" \"${x-unset}\"",
    "output": "parent:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -m; ( printf \"inside:%s\\n\" \"$x\" ) <<<${x:=side}; printf \"parent:%s\\n\" \"${x-unset}\"",
    "output": "inside:side\nparent:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -m; ! ( : ) 2>/dev/null >${x:=/nonexistent-parent-dir/out}; printf \"parent:%s:%s:%s\\n\" \"${x-unset}\" \"$?\" \"${PIPESTATUS[*]}\"",
    "output": "parent:unset:1:0\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "( set -u; : ) <<<${x:=side}; printf \"parent:%s\\n\" \"${x-unset}\"",
    "output": "parent:unset\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; ( : ) 2>/dev/null <<<${missing}; printf \"parent:%s\\n\" \"$?\"",
    "output": "parent:127\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "! ( : ) 2>/dev/null <<<${missing:?bad}; printf \"parent:%s\\n\" \"$?\"",
    "output": "parent:0\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "readonly x=before; ( : ) 2>/dev/null <<<$((x=2)); printf \"parent:%s:%s\\n\" \"$x\" \"$?\"",
    "output": "parent:before:1\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "a=(); ( : ) 2>/dev/null {a[-1]}>/dev/null; printf \"parent:%s:%s\\n\" \"$?\" \"${a[*]}\"",
    "output": "parent:1:\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "readonly fd=10; ( : ) 2>/dev/null {fd}>/dev/null; printf \"parent:%s:%s\\n\" \"$fd\" \"$?\"",
    "output": "parent:10:1\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; ( : ) 2>/dev/null <<<${missing}; printf \"%s\\n\" \"$?\"",
    "output": "127\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; ( ( : ) 2>/dev/null <<<${missing}; printf \"inner:%s\\n\" \"$?\" ); printf \"%s\\n\" \"$?\"",
    "output": "inner:1\n0\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; ( : ) 2>/dev/null <<<$(printf \"%s\" \"$missing\"); printf \"%s\\n\" \"$?\"",
    "output": "0\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; ( : ) 2>/dev/null <<<$((missing)); printf \"%s\\n\" \"$?\"",
    "output": "127\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; ( : ) 2>/dev/null <<<${a[missing]}; printf \"%s\\n\" \"$?\"",
    "output": "127\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; ! ( : ) 2>/dev/null <<<${missing}; printf \"%s\\n\" \"$?\"",
    "output": "0\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; f() ( : ) 2>/dev/null <<<${missing}; f; printf \"%s\\n\" \"$?\"",
    "output": "127\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; ( : ) 2>/dev/null <<<$((x=missing)); printf \"%s\\n\" \"$?\"",
    "output": "127\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -u; ( ( : ) 2>/dev/null <<<$((missing)); printf \"inner:%s\\n\" \"$?\" ); printf \"%s\\n\" \"$?\"",
    "output": "inner:1\n0\n",
    "status": 0,
    "stderr": ""
  }
];
for (const entry of cases) test('subshell redirection scope survives every checkpoint: ' + entry.source, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry([
    createPrintfCommand(), { name: 'true', execute: () => ({ exitCode: 0 }) }, { name: 'false', execute: () => ({ exitCode: 1 }) },
  ]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    const expected = entry.stderr.split('\n').filter(Boolean).map(line => line.slice(line.indexOf(': ', line.indexOf(': ') + 2) + 2));
    if (expected.length) for (const message of expected) assert.ok(diagnostic.includes(message), diagnostic);
    else assert.equal(diagnostic, '');
  } finally { await fs.destroy(); }
});

test('subshell redirect substitutions and body effects execute once across every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'effect', execute: async context => {
      calls.push(['effect', ...context.args]);
      await context.stdout.write(new TextEncoder().encode(context.args[0]));
      return { exitCode: 0 };
    } },
    { name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = '(record "$x"; record body) <<<${x:=$(effect side)}; record "${x-unset}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(calls, [['effect', 'side'], ['side'], ['body'], ['unset']]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('termination during subshell redirect setup leaves the parent environment and handler intact', async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "record parent-handler" TERM; (record child) <<<${x:=side}; record "${x-unset}" "$?"';
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-redirection') { execution.deliverSignal('TERM'); delivered = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(delivered);
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(calls, [['unset', '143']]);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.traps.TERM?.source, 'record parent-handler');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('subshell redirect snapshots reject inconsistent child ownership before effects', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = '( : ) <<<${x:=side}';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      if ((await execution.step()).kind === 'before-redirection') break;
    }
    const snapshot = execution.snapshot();
    for (const mutation of ['scope', 'failure', 'body', 'owner', 'foreign', 'version']) {
      const state = JSON.parse(snapshot) as Snapshot;
      const child = state.frames.find(frame => frame.kind === 'subshell')!;
      const body = state.frames.find(frame => frame.kind === 'subshell-body')!;
      assert.equal(child.kind, 'subshell'); assert.equal(body.kind, 'subshell-body');
      if (mutation === 'scope') delete child.redirecting;
      else if (mutation === 'failure') child.redirectFailure = true;
      else if (mutation === 'body') body.phase = 'body';
      else if (mutation === 'owner') Object.assign(body, { command: 1 });
      else if (mutation === 'foreign') Object.assign(state.frames[0]!, { redirecting: true });
      else Object.assign(state, { version: 136 });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), { name: 'TypeError', message: 'Invalid durable shell snapshot' }, mutation);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    assert.equal((await execution.run()).exitCode, 0);
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).variables.x, undefined);
  } finally { await fs.destroy(); }
});

test('subshell EXIT output keeps its redirected file until cleanup completes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = '(trap "printf exit" EXIT; printf body) >/output; printf parent';
  let execution = new DurableExecution(source, { fs, commands }), closes = 0;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-close') closes++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/output')), 'bodyexit');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'parent');
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(closes, 1);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('termination during failed subshell redirect cleanup replaces the redirect status', async () => {
  const fs = createMemoryFuseFileSystem(), statuses: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { statuses.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const source = '( : ) >/opened >/missing/out; record "$?"';
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-close') { execution.deliverSignal('TERM'); delivered = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(delivered);
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(statuses, ['143']);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
