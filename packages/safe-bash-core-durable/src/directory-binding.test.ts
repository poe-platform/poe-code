import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; reference processes are never needed by this suite.
const cases = [
  {
    "source": "unset PWD; declare -n PWD=target; cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$target\" \"$OLDPWD\" \"${!PWD}\"",
    "status": 0,
    "stdout": "<0></origin/a></origin/a><><target>\n"
  },
  {
    "source": "unset OLDPWD; declare -n OLDPWD=target; cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$target\" \"${!OLDPWD}\"",
    "status": 0,
    "stdout": "<0></origin/a></origin><target>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=ref ref=target; cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$target\" \"${!PWD}\"",
    "status": 0,
    "stdout": "<0></origin/a></origin/a><target>\n"
  },
  {
    "source": "unset PWD; i=0; declare -n PWD=\"a[i++]\"; cd \"$ROOT/a\"; record \"$?\" \"$i\" \"${a[0]}\" \"${a[1]}\" \"${a[2]}\"",
    "status": 0,
    "stdout": "<0><1></origin/a><><>\n"
  },
  {
    "source": "unset OLDPWD; i=0; declare -n OLDPWD=\"a[i++]\"; cd \"$ROOT/a\"; record \"$?\" \"$i\" \"${a[0]}\" \"${a[1]}\"",
    "status": 0,
    "stdout": "<0><1></origin><>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=target; readonly target=locked; cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$target\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<1><locked><locked><locked>\n"
  },
  {
    "source": "declare -i PWD; trap 'record exit \"$?\" \"$OLDPWD\"' EXIT; cd \"$ROOT/a\"; record bad",
    "status": 1,
    "stdout": "<exit><1></origin>\n"
  },
  {
    "source": "declare -i OLDPWD; trap 'record exit \"$?\" \"$PWD\"' EXIT; cd \"$ROOT/a\"; record bad",
    "status": 1,
    "stdout": "<exit><1></origin>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=PWD; cd \"$ROOT/a\"; record \"$?\" \"${!PWD}\"",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "unset PWD; declare -n PWD; cd \"$ROOT/a\"; record \"$?\" \"${PWD-unset}\"",
    "status": 0,
    "stdout": "<0><unset>\n"
  },
  {
    "source": "unset PWD; i=0; a=(zero one two); declare -n PWD=\"a[i++]\"; cd \"$ROOT/a\"; record \"$?\" \"$i\" \"${a[@]}\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<0><1></origin/a><one><two><>\n"
  },
  {
    "source": "unset PWD; a=(zero one); declare -n PWD=\"a[1]\"; cd \"$ROOT/a\"; record \"$?\" \"${a[@]}\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<0><zero></origin/a><>\n"
  },
  {
    "source": "unset PWD; declare -A a=([x]=old); declare -n PWD=\"a[x]\"; cd \"$ROOT/a\"; record \"$?\" \"${a[x]}\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<0></origin/a><>\n"
  },
  {
    "source": "unset PWD; declare -rn PWD=target; cd \"$ROOT/a\"; record \"$?\" \"$target\"",
    "status": 0,
    "stdout": "<0></origin/a>\n"
  },
  {
    "source": "unset OLDPWD; declare -n OLDPWD; cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"${OLDPWD-unset}\"",
    "status": 0,
    "stdout": "<0></origin/a><unset>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=target; PWD=fake cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$target\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<0><><><fake>\n"
  },
  {
    "source": "unset OLDPWD; declare -n OLDPWD=target; OLDPWD=fake cd \"$ROOT/a\"; record \"$?\" \"$OLDPWD\" \"$target\"",
    "status": 0,
    "stdout": "<0><><>\n"
  },
  {
    "source": "PWD=\"i++\"; i=0; declare -i OLDPWD; cd \"$ROOT/a\"; record \"$?\" \"$i\" \"$OLDPWD\" \"$PWD\"",
    "status": 0,
    "stdout": "<0><1><0></origin/a>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=target; pushd \"$ROOT/a\"; record \"$?\" \"$target\"; popd; record \"$?\" \"$target\"",
    "status": 0,
    "stdout": "/origin/a /origin\n<0></origin/a>\n/origin\n<0></origin>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=target; f() { local target=local; cd \"$ROOT/a\"; record \"$?\" \"$target\"; }; f; record \"${target-unset}\"",
    "status": 0,
    "stdout": "<0></origin/a>\n<unset>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=ref ref=target; declare -n target; cd \"$ROOT/a\"; record \"$?\" \"${target-unset}\"",
    "status": 0,
    "stdout": "<0><unset>\n"
  },
  {
    "source": "unset PWD OLDPWD; a=(zero one); declare -n OLDPWD=\"a[1]\"; cd \"$ROOT/a\"; record \"$?\" \"${a[0]}\" \"${a[1]-missing}\"",
    "status": 0,
    "stdout": "<0><zero><missing>\n"
  },
  {
    "source": "unset PWD OLDPWD; declare -n OLDPWD=\"a[1]\"; cd \"$ROOT/a\"; record \"$?\" \"${a[1]-missing}\"",
    "status": 0,
    "stdout": "<0><missing>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=ref ref=PWD; cd \"$ROOT/a\"; record \"$?\" \"${PWD-unset}\"",
    "status": 0,
    "stdout": "<0><unset>\n"
  },
  {
    "source": "f() { local -n PWD=PWD; cd \"$ROOT/a\"; record \"$?\" \"$PWD\"; }; f; record \"$PWD\"",
    "status": 0,
    "stdout": "<0></origin/a>\n</origin/a>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=\"a[-1]\"; cd \"$ROOT/a\"; record \"$?\" \"${a[0]-missing}\"",
    "status": 0,
    "stdout": "<0><missing>\n"
  },
  {
    "source": "PWD=old; declare -l OLDPWD; cd \"$ROOT/a\"; record \"$?\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<0><old>\n"
  },
  {
    "source": "unset PWD OLDPWD; a=(zero one); declare -n OLDPWD=\"a[1]\"; cd \"$ROOT/a\"; declare -p a; record \"${#a[@]}\" \"${!a[@]}\"",
    "status": 0,
    "stdout": "declare -a a=([0]=\"zero\" [1]=)\n<2><0><1>\n"
  },
  {
    "source": "unset PWD OLDPWD; declare -n OLDPWD=\"a[1]\"; cd \"$ROOT/a\"; declare -p a; record \"${#a[@]}\" \"${!a[@]}\"",
    "status": 0,
    "stdout": "declare -a a=([1]=)\n<1><1>\n"
  },
  {
    "source": "unset PWD OLDPWD; declare -A a=([x]=old); declare -n OLDPWD=\"a[x]\"; cd \"$ROOT/a\"; declare -p a; record \"${#a[@]}\" \"${!a[@]}\"",
    "status": 0,
    "stdout": "declare -A a=([x]= )\n<1><x>\n"
  },
  {
    "source": "unset PWD OLDPWD; OLDPWD=(zero one); cd \"$ROOT/a\"; declare -p OLDPWD; record \"${OLDPWD[0]-missing}\" \"${OLDPWD[1]}\"",
    "status": 0,
    "stdout": "declare -a OLDPWD=([0]= [1]=\"one\")\n<missing><one>\n"
  },
  {
    "source": "unset PWD OLDPWD; declare -A OLDPWD=([0]=zero [x]=one); cd \"$ROOT/a\"; declare -p OLDPWD; record \"${OLDPWD[0]-missing}\" \"${OLDPWD[x]}\"",
    "status": 0,
    "stdout": "declare -A OLDPWD=([0]= [x]=\"one\" )\n<missing><one>\n"
  },
  {
    "source": "declare -i PWD; PWD=fake cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$OLDPWD\"",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "declare -i OLDPWD; OLDPWD=fake cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$OLDPWD\"",
    "status": 1,
    "stdout": ""
  },
  {
    "source": "unset PWD; declare -n PWD=target; target=existing; PWD=fake cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$target\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<0><existing><existing><fake>\n"
  },
  {
    "source": "unset PWD; declare -rn PWD=target; PWD=fake cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$target\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<0><><><fake>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=target; target=fake cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$target\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<0><><><fake>\n"
  },
  {
    "source": "unset PWD; declare -n PWD=target; readonly target=locked; PWD=fake cd \"$ROOT/a\"; record \"$?\" \"$PWD\" \"$target\" \"$OLDPWD\"",
    "status": 0,
    "stdout": "<1><locked><locked><locked>\n"
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`directory variable binding: ${fixture.source}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/origin/a', { recursive: true });
  const commands = new CommandRegistry([{ name: 'record', async execute(context) {
    await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join('') + '\n')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, cwd: '/origin', env: { ROOT: '/origin', PWD: '/origin' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
  } finally { await fs.destroy(); }
});

for (const name of ['OLDPWD', 'PWD']) test(`directory binding snapshot validates publication progress before ${name}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target');
  const source = 'cd /target', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 80; count++) {
      const event = await execution.step(); if (event.kind === 'before-directory-assignment' && event.name === name) { reached = true; break; }
    }
    assert.ok(reached); const snapshot = execution.snapshot();
    for (const invalid of [undefined, 0, {}, ['string'], [256]]) {
      const state = JSON.parse(snapshot), frame = state.frames.find((entry: { kind: string }) => entry.kind === 'directory-change');
      frame.previous = invalid;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands }); await restored.run();
    assert.equal(restored.result.exitCode, 0); assert.equal(JSON.parse(restored.snapshot()).variables.PWD, '/target');
  } finally { await fs.destroy(); }
});

for (const name of ['OLDPWD', 'PWD']) test(`KILL preserves completed directory assignments before ${name}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target');
  const source = 'cd /target; record bad', commands = new CommandRegistry([{ name: 'record', execute: () => { assert.fail('Command after KILL'); } }]);
  let execution = new DurableExecution(source, { fs, commands, env: { PWD: '/', OLDPWD: '/old' } });
  try {
    let reached = false;
    for (let count = 0; count < 80; count++) {
      const event = await execution.step(); if (event.kind === 'before-directory-assignment' && event.name === name) { reached = true; break; }
    }
    assert.ok(reached); execution.deliverSignal('KILL', '0');
    for (let count = 0; count < 80 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.cwd, '/target'); assert.equal(state.variables.PWD, '/');
    assert.equal(state.variables.OLDPWD, name === 'OLDPWD' ? '/old' : '/');
  } finally { await fs.destroy(); }
});

test('directory nameref command substitutions run once across every assignment boundary', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target');
  const rows: string[][] = [];
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'key', async execute(context) { calls++; assert.equal(context.cwd, '/target'); await context.stdout.write(new TextEncoder().encode('1')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `unset PWD; declare -n PWD='a[$(key)]'; cd /target; record "${'${a[1]}'}" "${'${!PWD}'}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    assert.deepEqual(rows, [['/target', 'a[$(key)]']]);
  } finally { await fs.destroy(); }
});
