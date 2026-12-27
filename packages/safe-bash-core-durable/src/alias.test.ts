import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded native results; unit tests execute only the durable core.
const cases = [
  {
    "source": "alias ll='printf hi'; alias ll",
    "status": 0,
    "stdout": "alias ll='printf hi'\n",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias ll='printf hi'\nll",
    "status": 0,
    "stdout": "hi",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias ll='printf hi'; ll(){ printf function; }\nll",
    "status": 0,
    "stdout": "hi",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias a='b'; alias b='printf chained'\na",
    "status": 0,
    "stdout": "chained",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias printf='printf prefix'\nprintf suffix",
    "status": 0,
    "stdout": "prefix",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias first='printf '; alias word='replaced'\nfirst word",
    "status": 0,
    "stdout": "replaced",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias first='printf'; alias word='replaced'\nfirst word",
    "status": 0,
    "stdout": "word",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias begin='for value in one two; do'; alias end='done'\nbegin printf '<%s>' \"$value\"; end",
    "status": 0,
    "stdout": "<one><two>",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias say='printf first'\nf(){ say; }\nalias say='printf second'\nf; say",
    "status": 0,
    "stdout": "firstsecond",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias say='printf first'\nf(){ printf '<%s>' \"$(say)\"; }\nalias say='printf second'\nf",
    "status": 0,
    "stdout": "<second>",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf aliased'\n(unalias x); x",
    "status": 0,
    "stdout": "aliased",
    "stderr": ""
  },
  {
    "source": "alias x=one y=two; unalias x; alias -p",
    "status": 0,
    "stdout": "alias y='two'\n",
    "stderr": ""
  },
  {
    "source": "alias z=last a=first; alias -p a; unalias -a; alias",
    "status": 0,
    "stdout": "alias a='first'\nalias z='last'\nalias a='first'\n",
    "stderr": ""
  },
  {
    "source": "alias -- -x=value; alias -- -x",
    "status": 0,
    "stdout": "alias -- -x='value'\n",
    "stderr": ""
  },
  {
    "source": "alias 'name=value with '\"'\"'quote' ; alias name",
    "status": 0,
    "stdout": "alias name='value with '\\''quote'\n",
    "stderr": ""
  },
  {
    "source": "x(){ printf quoted; }; shopt -s expand_aliases; alias x='printf yes'\n'x'; \\x; printf '%s' x",
    "status": 0,
    "stdout": "quotedquotedx",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf yes'\nx=unused x",
    "status": 0,
    "stdout": "yes",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf yes'\nx >&2",
    "status": 0,
    "stdout": "",
    "stderr": "yes"
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf yes'\n! x",
    "status": 1,
    "stdout": "yes",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf yes'\nif x; then x; fi",
    "status": 0,
    "stdout": "yesyes",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias a='b'; alias b='a'\na(){ printf cycle; }\na",
    "status": 0,
    "stdout": "cycle",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias a=''\na\nprintf after",
    "status": 0,
    "stdout": "after",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias a=''\na printf after",
    "status": 0,
    "stdout": "after",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias a='printf one\nprintf two'\na; printf three",
    "status": 0,
    "stdout": "onetwothree",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias a='printf '; alias b='c '; alias c='replaced'; alias d='last'\na b d",
    "status": 0,
    "stdout": "replaced",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias start='if'; alias end='fi'\nstart :; then printf yes; end",
    "status": 0,
    "stdout": "yes",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias start='{'; alias end='}'\nstart printf yes; end",
    "status": 0,
    "stdout": "yes",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='for i in a b; do printf %s \"$i\"; done'\nx",
    "status": 0,
    "stdout": "ab",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='declare -a a=(one two)'\nx; printf '<%s>' \"${a[@]}\"",
    "status": 0,
    "stdout": "<one><two>",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf \"$(printf inner)\"'\nx",
    "status": 0,
    "stdout": "inner",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf `printf inner`'\nx",
    "status": 0,
    "stdout": "inner",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf old'\nf(){ printf '%s' \"$(x)\"; }; alias x='printf new'; f",
    "status": 0,
    "stdout": "new",
    "stderr": ""
  },
  {
    "source": "f(){ printf '%s' \"$(x)\"; }; shopt -s expand_aliases; alias x='printf new'; f",
    "status": 0,
    "stdout": "new",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf old'\nf(){ x; }; shopt -u expand_aliases; f",
    "status": 0,
    "stdout": "old",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf old'\neval 'x'; alias x='printf new'; eval 'x'",
    "status": 0,
    "stdout": "oldnew",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf parent'\n( alias x='printf child'; eval x ); x",
    "status": 0,
    "stdout": "childparent",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf parent'\nprintf '%s' \"$(alias x='printf child'\nx)\"; x",
    "status": 0,
    "stdout": "childparent",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf hi'\nf(){ x; }; declare -f f",
    "status": 0,
    "stdout": "f () \n{ \n    printf hi\n}\n",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf $'\"'\"'\\u0080'\"'\"'\n'\nx",
    "status": 0,
    "stdout": "\u0080",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf hi'\nf(){ printf '%s' \"$(x)\"; }; declare -f f",
    "status": 0,
    "stdout": "f () \n{ \n    printf '%s' \"$(x)\"\n}\n",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf yes'\nprintf '<%s>' x; printf '<%s>' \"x\"",
    "status": 0,
    "stdout": "<x><x>",
    "stderr": ""
  },
  {
    "source": "alias x=one; enable -n alias; alias(){ printf function; }; alias; builtin enable alias; builtin alias x",
    "status": 0,
    "stdout": "functionalias x='one'\n",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf hi'; type x; type -t x; command -v x; command -V x",
    "status": 0,
    "stdout": "x is aliased to `printf hi'\nalias\nalias x='printf hi'\nx is aliased to `printf hi'\n",
    "stderr": ""
  },
  {
    "source": "alias x='printf hi'; type x; command -v x",
    "status": 1,
    "stdout": "",
    "stderr": "type: x: not found\n"
  },
  {
    "source": "shopt -s expand_aliases; alias printf='printf hi'; type -a printf; type -at printf",
    "status": 0,
    "stdout": "printf is aliased to `printf hi'\nprintf is a shell builtin\nalias\nbuiltin\n",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf hi'; type -p x; command -v x",
    "status": 0,
    "stdout": "alias x='printf hi'\n",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias then='printf hi'; type then; command -v then",
    "status": 0,
    "stdout": "then is aliased to `printf hi'\nalias then='printf hi'\n",
    "stderr": ""
  },
  {
    "source": "alias missing; alias 'a/b=value' good=ok; alias good; unalias missing; alias '=empty'",
    "status": 1,
    "stdout": "alias good='ok'\n",
    "stderr": "alias: missing: not found\nalias: `a/b': invalid alias name\nunalias: missing: not found\nalias: =empty: not found\n"
  },
  {
    "source": "alias -z",
    "status": 2,
    "stdout": "",
    "stderr": "alias: -z: invalid option\nalias: usage: alias [-p] [name[=value] ... ]\n"
  },
  {
    "source": "unalias -z",
    "status": 2,
    "stdout": "",
    "stderr": "unalias: -z: invalid option\nunalias: usage: unalias [-a] name [name ...]\n"
  },
  {
    "source": "unalias",
    "status": 2,
    "stdout": "",
    "stderr": "unalias: usage: unalias [-a] name [name ...]\n"
  },
  {
    "source": "alias -p missing",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "alias good=ok; unalias -a ignored; alias",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "alias x=first y=second; alias -p x=changed y; alias -p",
    "status": 0,
    "stdout": "alias x='first'\nalias y='second'\nalias y='second'\nalias x='changed'\nalias y='second'\n",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf hi'\nprintf '%s' \"$(x)\"; printf '%s' `x`",
    "status": 0,
    "stdout": "hihi",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf hi'\nfor i in a b; do x; done",
    "status": 0,
    "stdout": "hihi",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf hi'\nprintf '%s' \"$(x)\"; alias x='printf later'; printf '%s' \"$(x)\"",
    "status": 0,
    "stdout": "hilater",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf first'\nf(){ read -r a < <(x); printf '%s' \"$a\"; }\nalias x='printf second'\nf",
    "status": 0,
    "stdout": "second",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf hi'\nf(){ x; }; alias x='printf changed'; declare -f f",
    "status": 0,
    "stdout": "f () \n{ \n    printf hi\n}\n",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf hi'\nf(){ printf '%s' \"$(x)\"; }; shopt -u expand_aliases\nx(){ printf function; }; f",
    "status": 0,
    "stdout": "function",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf '; alias y='replaced'\nx >&2 y; printf done",
    "status": 0,
    "stdout": "done",
    "stderr": "y"
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf '; alias y='replaced'\nx 'y' y",
    "status": 0,
    "stdout": "y",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias a='printf '; alias b='one'\na b; a b",
    "status": 0,
    "stdout": "oneone",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='printf \"$(alias z=\"printf inner\"\nz)\"'\nx",
    "status": 0,
    "stdout": "inner",
    "stderr": ""
  },
  {
    "source": "shopt -s expand_aliases; alias x='read value < <(alias z=\"printf inner\"\nz); printf %s \"$value\"'\nx",
    "status": 0,
    "stdout": "inner",
    "stderr": ""
  }
];

for (const entry of cases) for (const restore of [false, true]) test(`${restore ? 'restored' : 'continuous'} aliases: ${entry.source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(Buffer.from(execution.result.stdout).toString(), entry.stdout);
    assert.equal(Buffer.from(execution.result.stderr).toString(), entry.stderr);
  } finally { await fs.destroy(); }
});

test('alias changes pause before each mutation and retain selected listing rows through signals', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `trap 'alias a=changed c=added' USR1; alias a=one b=two; alias -p; unalias a; unalias -a`;
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  const changes: string[] = [];
  try {
    for (let step = 0; step < 250 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'before-alias-change') {
        changes.push(event.action + ':' + String(event.name));
        const saved = JSON.parse(execution.snapshot());
        if (event.name === 'b') assert.deepEqual(saved.aliases, [{ name: 'a', value: 'one' }]);
      }
      if (event.kind === 'before-alias-listing' && !delivered) { execution.deliverSignal('USR1'); delivered = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.deepEqual(changes, ['set:a', 'set:b', 'set:a', 'set:c', 'remove:a', 'clear:null']);
    assert.equal(Buffer.from(execution.result.stdout).toString(), "alias a='one'\nalias b='two'\n");
    assert.deepEqual(JSON.parse(execution.snapshot()).aliases, []);
  } finally { await fs.destroy(); }
});

test('source streams retain alias parsing settings and never repeat completed host calls', async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[][] = [];
  const commands = new CommandRegistry([{ name: 'effect', execute(context) { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'shopt -s expand_aliases; source /dev/stdin';
  const stdin = "alias x='effect first'\nf(){ x; }\nalias x='effect second'\nf; x\n";
  let execution = new DurableExecution(source, { fs, commands, stdin });
  try {
    for (let step = 0; step < 300 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(calls, [['first'], ['second']]);
  } finally { await fs.destroy(); }
});

test('alias listings drain through two-byte streaming pipes and isolate child changes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `alias a=one b=two; alias -p | { while IFS= read -r line; do printf '%s\n' "$line"; done; unalias -a; }; alias a`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let step = 0; step < 2000 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(Buffer.from(execution.result.stdout).toString(), "alias a='one'\nalias b='two'\nalias a='one'\n");
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('alias snapshots reject invalid environments, parsing inventories and mutation cursors', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "shopt -s expand_aliases; alias a='printf one' b='printf two'\na; alias -p";
  const execution = new DurableExecution(source, { fs, commands });
  const mutations: ((state: ReturnType<typeof JSON.parse>) => void)[] = [
    state => { state.aliases = [{ name: 'a/b', value: 'bad' }]; },
    state => { state.aliases = [{ name: 'x', value: 'one' }, { name: 'x', value: 'two' }]; },
    state => { state.aliases = [{ name: [65], value: 'noncanonical' }]; },
    state => { state.expand_aliases = 1; },
    state => { state.sources.at(-1).aliases = [{ name: 'x', value: {} }]; },
    state => { state.frames.at(-1).index = 100; },
    state => { state.frames.at(-1).rows.reverse(); },
    state => { state.version--; },
  ];
  try {
    for (let step = 0; step < 200; step++) {
      const event = await execution.step();
      if (event.kind !== 'before-alias-listing') continue;
      for (const mutate of mutations) {
        const state = JSON.parse(execution.snapshot()); mutate(state);
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      }
      return;
    }
    assert.fail('missing alias listing boundary');
  } finally { await fs.destroy(); }
});

test('raw alias names and values survive parsing, lookup, listings and checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = Uint8Array.from([
    ...Buffer.from("shopt -s expand_aliases; alias '"), 128, ...Buffer.from("=printf "), 255,
    ...Buffer.from("'\n"), 128, ...Buffer.from("; alias; type -t '"), 128, ...Buffer.from("'"),
  ]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 200 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if ('offset' in event) assert.ok(event.offset <= event.source.length, JSON.stringify(event));
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual([...execution.result.stdout], [255, ...Buffer.from('alias '), 128, ...Buffer.from("='printf "), 255, ...Buffer.from("'\nalias\n")]);
  } finally { await fs.destroy(); }
});

test('early pipe readers release an alias listing without replaying output', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "alias a=one b=two c=three; set -o pipefail; alias -p | { read -N 1 first; }; result=$?";
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
  try {
    for (let step = 0; step < 400 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(JSON.parse(execution.snapshot()).variables.result, '141');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const depth of [2, undefined]) test(`alias chains stop at the ${depth ?? 'default'} syntax ceiling before effects`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute() { calls++; return { exitCode: 0 }; } }]);
  const count = (depth ?? 128) + 1;
  const definitions = Array.from({ length: count }, (_, index) => `a${index}=${index + 1 === count ? 'effect' : 'a' + (index + 1)}`).join(' ');
  const source = `shopt -s expand_aliases; alias ${definitions}\na0`;
  let execution = new DurableExecution(source, { fs, commands, ...(depth === undefined ? {} : { limits: { maxSyntaxDepth: depth } }) });
  try {
    await assert.rejects(async () => {
      for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /Syntax depth limit exceeded/);
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

test('deferred alias input units map pause events to original text and reject forged cursors', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = "shopt -s expand_aliases; alias x='printf \"$(alias z=\"printf inner\"\nz)\"'\nx";
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let step = 0; step < 200 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if ('offset' in event) assert.ok(event.offset <= event.source.length, JSON.stringify(event));
      const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      if (event.kind === 'before-dispatch' && event.args[0] === 'printf' && event.args[1] === 'inner') {
        assert.ok(state.sources.at(-1).offset > source.length);
        state.sources.at(-1).offset++;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
        checked = true;
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(checked);
    assert.equal(Buffer.from(execution.result.stdout).toString(), 'inner');
  } finally { await fs.destroy(); }
});
