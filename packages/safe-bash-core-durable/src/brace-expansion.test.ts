import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments, readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {"source": "record a{b,c}d {a,b}{1,2}", "status": 0, "rows": [["abd", "acd", "a1", "a2", "b1", "b2"]]},
  {"source": "record {,x,,} {x} {}", "status": 0, "rows": [["x", "{x}", "{}"]]},
  {"source": "record '{a,b}' \"{a,b}\" \\{a,b\\} {a,\"b,c\",d}", "status": 0, "rows": [["{a,b}", "{a,b}", "{a,b}", "a", "b,c", "d"]]},
  {"source": "record {{a,b},{c,d}} {a,{b,c},d}", "status": 0, "rows": [["a", "b", "c", "d", "a", "b", "c", "d"]]},
  {"source": "record {1..4} {4..1} {3..-2..2} {01..5} {-03..2}", "status": 0, "rows": [["1", "2", "3", "4", "4", "3", "2", "1", "3", "1", "-1", "01", "02", "03", "04", "05", "-03", "-02", "-01", "000", "001", "002"]]},
  {"source": "record {a..f..2} {Z..a} {a..Z} {f..a..-2}", "status": 0, "rows": [["a", "c", "e", "Z", "[", "", "]", "^", "_", "`", "a", "a", "`", "_", "^", "]", "", "[", "Z", "f", "d", "b"]]},
  {"source": "record {1..3..0} {1..3..-1} {1..3..4}", "status": 0, "rows": [["1", "2", "3", "1", "2", "3", "1"]]},
  {"source": "record {1..3..bad} {a..3} {1..a} {1...3} {1..3,other}", "status": 0, "rows": [["{1..3..bad}", "{a..3}", "{1..a}", "{1...3}", "1..3", "other"]]},
  {"source": "record {a{b,c} {a,b}} {{a,b} {{a,b}}", "status": 0, "rows": [["{ab", "{ac", "a}", "b}", "{a", "{b", "{a}", "{b}"]]},
  {"source": "record {a,b\\,c,d} {a,b\\}c,d} {a,\\{b,c}", "status": 0, "rows": [["a", "b,c", "d", "a", "b}c", "d", "a", "{b", "c"]]},
  {"source": "v=x; record {$v,y} ${v}{a,b}; v=\"{a,b}\"; record $v", "status": 0, "rows": [["x", "y", "xa", "xb"], ["{a,b}"]]},
  {"source": "record ${missing:-{a,b}} \"${missing:-{a,b}}\"", "status": 0, "rows": [["{a,b}", "{a,b}"]]},
  {"source": "x={a,b}; record \"$x\"; declare x={a,b}; record \"$x\"; export x={c,d}; record \"$x\"", "status": 0, "rows": [["{a,b}"], ["b"], ["d"]]},
  {"source": "x=({1..3} pre{a,b}); record \"${x[@]}\"", "status": 0, "rows": [["1", "2", "3", "prea", "preb"]]},
  {"source": "x=([0]={a,b}); record \"${x[@]}\"", "status": 0, "rows": [["[0]=a", "[0]=b"]]},
  {"source": "for x in a{1,2} {3..1}; do record \"$x\"; done", "status": 0, "rows": [["a1"], ["a2"], ["3"], ["2"], ["1"]]},
  {"source": "case {a,b} in \"{a,b}\") record case;; esac; [[ {a,b} == \"{a,b}\" ]]; record \"$?\"", "status": 0, "rows": [["case"], ["0"]]},
  {"source": "record A{000..004..2}Z {-02..02..2} {+01..+3}", "status": 0, "rows": [["A000Z", "A002Z", "A004Z", "-02", "000", "002", "1", "2", "3"]]},
  {"source": "record {a..a} {0..0} {00..0} {a..c..02}", "status": 0, "rows": [["a", "0", "00", "a", "c"]]},
  {"source": "record {a,,b}{,x}", "status": 0, "rows": [["a", "ax", "x", "b", "bx"]]},
  {"source": "record {a,b}\"\" {\"\",x} {a,b}\\*", "status": 0, "rows": [["a", "b", "", "x", "a*", "b*"]]},
  {"source": "HOME=/home/test; record ~{,/sub} {~,other} {a,b}~", "status": 0, "rows": [["/home/test", "/home/test/sub", "/home/test", "other", "a~", "b~"]]},
  {"source": "set -- a{1,2}; record \"$@\"; shift; record \"$@\"", "status": 0, "rows": [["a1", "a2"], ["a2"]]},
  {"source": "eval 'record x{a,b}y'", "status": 0, "rows": [["xay", "xby"]]},
  {"source": "f() { record {a,b}; }; f; f", "status": 0, "rows": [["a", "b"], ["a", "b"]]},
  {"source": "x=([3]={a,b}); record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [["[3]=a", "[3]=b", "0", "1"]]},
  {"source": "i=0; x=([$((i++))]={a,b}); record \"$i\" \"${x[@]}\"", "status": 0, "rows": [["2", "[0]=a", "[1]=b"]]},
  {"source": "x=([1+2]={a,b}); record \"${x[@]}\"", "status": 0, "rows": [["[1+2]=a", "[1+2]=b"]]},
  {"source": "x=([{1,2}]=value); record \"${x[@]}\"", "status": 0, "rows": [["[1]=value", "[2]=value"]]},
  {"source": "x=([3]+={a,b}); record \"${x[@]}\"", "status": 0, "rows": [["[3]+=a", "[3]+=b"]]},
  {"source": "HOME=/home/test; x=([0]=~{,/sub}); record \"${x[@]}\"", "status": 0, "rows": [["[0]=~", "[0]=~/sub"]]},
  {"source": "x=([\"a b\"]={a,b}); record \"${x[@]}\"", "status": 0, "rows": [["[a b]=a", "[a b]=b"]]},
  {"source": "declare -A x=([key]={a,b}); record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [["{a,b}", "key"]]},
  {"source": "declare x[0]={a,b}; record \"${x[@]}\"", "status": 0, "rows": [["b"]]},

  {"source": "i=0; declare x[$((i++))]={a,b}; record \"$i\" \"${x[@]}\"", "status": 0, "rows": [["2", "a", "b"]]},
  {"source": "i=0; declare x[i++]={a,b}; record \"$i\" \"${x[@]}\"", "status": 0, "rows": [["2", "a", "b"]]},
  {"source": "declare -A x[{a,b}]=one; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [["one", "one", "b", "a"]]},
  {"source": "declare -A x[\"a b\"]={one,two}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [["two", "a b"]]},
  {"source": "declare x[0]={,b,}; record \"${x[@]}\"", "status": 0, "rows": [[""]]},
  {"source": "f() { local x[0]={one,two}; record \"${x[@]}\"; }; f", "status": 0, "rows": [["two"]]},

  { source: 'set +B; x=([3]={a,b}); record "${x[@]}" "${!x[@]}"', status: 0, rows: [['{a,b}', '3']] },
  { source: 'set +B; declare x[3]={a,b}; record "${x[@]}" "${!x[@]}"', status: 0, rows: [['{a,b}', '3']] },
  { source: 'set +B; declare -A x[{a,b}]=one; record "${x[@]}" "${!x[@]}"', status: 0, rows: [['one', '{a,b}']] },
  { source: 'record {-0..3} {0..-0} {+01..03} {01..+03}', status: 0, rows: [['0', '1', '2', '3', '0', '001', '002', '003', '001', '002', '003']] },
  { source: 'record {1..3..-9223372036854775808} {-9223372036854775808..9223372036854775807..9223372036854775807}', status: 0, rows: [['{1..3..-9223372036854775808}', '{-9223372036854775808..9223372036854775807..9223372036854775807}']] },
  {"source": "set -- a \"b c\"; record x{\"$@\",z}y", "status": 0, "rows": [["xa", "b cy", "xzy"]]},
  {"source": "set --; record x{\"$@\",z}y", "status": 0, "rows": [["xy", "xzy"]]},
  {"source": "set --; record {\"$@\",z} {x,\"$@\"}", "status": 0, "rows": [["z", "x"]]},
  {"source": "HOME=/home/me; declare x[0]=~{,/sub}; record \"${x[@]}\"", "status": 0, "rows": [["~/sub"]]},
  {"source": "HOME=/home/me; declare x[0]={~,~}/sub; record \"${x[@]}\"", "status": 0, "rows": [["~/sub"]]},
  {"source": "HOME=/home/me; declare x[0]=~:~{,/sub}; record \"${x[@]}\"", "status": 0, "rows": [["~:~/sub"]]},
  {"source": "set +B; x=([2]=first {a,b} [5]={x,y}); record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [["first", "{a,b}", "{x,y}", "2", "3", "5"]]},
  {"source": "declare x[0]={a,b} x[2]={c,d}; record \"${x[@]}\"", "status": 0, "rows": [["b", "d"]]},
  {"source": "declare x[0]={a,b}; set +B; declare x[2]={c,d}; record \"${x[@]}\"", "status": 0, "rows": [["b", "{c,d}"]]},
  {"source": "record {x{1..2},y}{,z}", "status": 0, "rows": [["x1", "x1z", "x2", "x2z", "y", "yz"]]},
  {"source": "record {a..z..-9223372036854775808}", "status": 0, "rows": [["{a..z..-9223372036854775808}"]]},
  {"source": "HOME=/home/me; declare x=~{,/sub}; record \"$x\"", "status": 0, "rows": [["~/sub"]]},
  {"source": "HOME=/home/me; declare x={~,other}; record \"$x\"", "status": 0, "rows": [["other"]]},
  {"source": "HOME=/home/me; record x={a,b}:~ x=~{,/sub} {~,other}:~", "status": 0, "rows": [["x=a:~", "x=b:~", "x=~", "x=~/sub", "/home/me:~", "other:~"]]},
  {"source": "HOME=/home/me; declare x={a,~}; record \"$x\"", "status": 0, "rows": [["~"]]},
  {"source": "HOME=/home/me; x=({~,/sub}); record \"${x[@]}\"", "status": 0, "rows": [["/home/me", "/sub"]]},
  {"source": "v=\"a b\"; declare x={c,$v}; record \"$x\"", "status": 0, "rows": [["a"]]},
  {"source": "v=\"a b\"; export x={c,$v}; record \"$x\"", "status": 0, "rows": [["a"]]},
  {"source": "v=\"a b\"; declare x[0]={c,$v}; record \"${x[@]}\"", "status": 0, "rows": [["a"]]},
  {"source": "i=0; v=\"a b\"; declare x[i++]={c,$v}; record \"$i\" \"${x[@]}\"", "status": 0, "rows": [["2", "c", "a"]]},
  {"source": "v=\"a b\"; declare -A x[$v]={c,d}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [[]]},
  {"source": "v=\"a b\"; declare -A x[\"$v\"]={c,d}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [["d", "a b"]]},
  {"source": "declare -A x[\"a]=b\"]={c,d}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [["b]=d", "a"]]},
  {"source": "declare -A x[\"a]z\"]={c,d}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [[]]},
  {"source": "declare -A x[\"a[b]\"]={c,d}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [["d", "a[b]"]]},
  {"source": "declare -A x[\"a]b[\"]={c,d}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [[]]},
  {"source": "declare -A x=([a]=old); declare -A x[\"a]+=b\"]={c,d}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [["oldb]=cb]=d", "a"]]},
  {"source": "v=\"b c\"; declare -A x[$v]={x,y}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [[]]},
  {"source": "declare -A x[\"quoted\\\"key\"]={a,b}; record \"${x[@]}\" \"${!x[@]}\"", "status": 0, "rows": [[]]},

];

for (const fixture of fixtures) test('brace expansion checkpoint recovery: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.deepEqual(rows, fixture.rows);
  } finally { await fs.destroy(); }
});

test('brace variants execute each selected substitution and arithmetic operation once across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('X' + calls)); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'i=0; record $(emit){a,b} {x,$(emit),y} $((i++)){u,v}; record "$i"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 3);
    assert.deepEqual(rows, [['X1a', 'X2b', 'x', 'X3', 'y', '0u', '1v'], ['2']]);
  } finally { await fs.destroy(); }
});

test('brace checkpoints keep completed words while later variants observe signal changes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `v=original; trap 'v=changed' USR1; record \${v}{a,b}`;
  let signalled = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-brace-word' && event.index === 1) {
        const snapshot = execution.snapshot();
        for (const mutation of ['ordinal', 'fraction', 'fields', 'phase', 'version']) {
          const state = JSON.parse(snapshot), frame = state.frames.at(-1);
          if (mutation === 'ordinal') frame.variant = 2;
          if (mutation === 'fraction') frame.variant = 0.5;
          if (mutation === 'fields') frame.brace.fields.push('x'.repeat(state.patternSteps + 1));
          if (mutation === 'phase') frame.part = 1;
          if (mutation === 'version') state.version = 80;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
        }
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.deepEqual(rows, [['originala', 'changedb']]);
  } finally { await fs.destroy(); }
});

test('brace range work stays bounded and its ceiling carries across restores', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Range budget admitted a command'); } }]);
  const source = 'effect {1..9223372036854775807}';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPatternSteps: 64 } });
  let boundaries = 0;
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 30; count++) {
        const event = await execution.step();
        if (event.kind === 'before-brace-word') boundaries++;
        execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
    }, /Pattern work limit/);
    assert.ok(boundaries > 1 && boundaries < 10);
  } finally { await fs.destroy(); }
});

test('braceexpand options inherit into children and restore the parent setting', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record {a,b}; set +B; record {a,b}; (set -B; record {a,b}); record {a,b}; set -o braceexpand; record {1..2}; set +o braceexpand; record {1..2}';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['a', 'b'], ['{a,b}'], ['a', 'b'], ['{a,b}'], ['1', '2'], ['{1..2}']]);
  } finally { await fs.destroy(); }
});

test('raw brace alternatives retain exact bytes through sources and variants', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = new Uint8Array([...new TextEncoder().encode('record {'), 255, 44, 254, ...new TextEncoder().encode('}{1,2}; eval $\'record {\\xff,\\xfe}\'')]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [[[255, 49], [255, 50], [254, 49], [254, 50]], [[255], [254]]]);
  } finally { await fs.destroy(); }
});

test('redirection brace ambiguity precedes file effects and here input keeps literal braces', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    calls++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = 'copy >/{one,two}; copy <<<{a,b} >/input; copy <<EOF >>/input\n{x,y}\nEOF\ncopy >/{only..only}';
  await writeFuseFile(fs, '/one', new TextEncoder().encode('retained'));
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 3);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/one')), 'retained');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/input')), '{a,b}\n{x,y}\n');
    assert.match(new TextDecoder().decode(execution.result.stderr), /ambiguous redirect/);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('array brace selection survives a later option change and declaration metadata rejects missing entries', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'set +B' USR1; x=([3]={a,b}); set -B; declare y[0]={c,d}; record "\${x[@]}" "\${y[@]}"`;
  let signalled = false, checked = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-brace-word' && event.index === 1) { execution.deliverSignal('USR1'); signalled = true; }
      if (event.kind === 'before-dispatch' && event.args[0] === 'declare') {
        const state = JSON.parse(execution.snapshot()); state.frames.at(-1).arrays = [];
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i); checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true); assert.equal(checked, true);
    assert.deepEqual(rows, [['[3]=a', '[3]=b', 'd']]);
  } finally { await fs.destroy(); }
});

test('braced declaration operands glob before assignment and retain plain matches across restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  for (const path of ['/x0=a', '/x0=b']) await writeFuseFile(fs, path, new Uint8Array());
  const source = 'declare x[0]={a,b}; record "$x0" "${x+x}"';
  let checked = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'declare') {
        assert.deepEqual(event.args, ['declare', 'x0=a', 'x0=b']);
        for (const mutation of ['key', 'append', 'expanded', 'argument']) {
          const state = JSON.parse(execution.snapshot()), entry = state.frames.at(-1).arrays[0];
          if (mutation === 'key') entry.key = '0';
          if (mutation === 'append') entry.append = false;
          if (mutation === 'expanded') entry.expanded = false;
          if (mutation === 'argument') entry.argument = 2;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
        }
        checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(checked, true); assert.deepEqual(rows, [['b', '']]);
  } finally { await fs.destroy(); }
});
