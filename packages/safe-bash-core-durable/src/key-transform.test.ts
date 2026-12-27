import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {"source": "record \"${x@K}\"; record \"${x[@]@K}\"; record \"${x[*]@K}\"; record \"${x[3]@K}\"; record \"${@@K}\"; record \"${*@K}\"", "status": 0, "rows": [[""], [], [""], [""], [], [""]]},
  {"source": "record \"${x@k}\"; record \"${x[@]@k}\"; record \"${x[*]@k}\"; record \"${x[3]@k}\"; record \"${@@k}\"; record \"${*@k}\"", "status": 0, "rows": [[""], [], [""], [""], [], [""]]},
  {"source": "x='one two'; record \"${x@K}\"; record \"${x[@]@K}\"; record \"${x[*]@K}\"; record \"${x[3]@K}\"; record \"${@@K}\"; record \"${*@K}\"", "status": 0, "rows": [["'one two'"], ["'one two'"], ["'one two'"], [""], [], [""]]},
  {"source": "x='one two'; record \"${x@k}\"; record \"${x[@]@k}\"; record \"${x[*]@k}\"; record \"${x[3]@k}\"; record \"${@@k}\"; record \"${*@k}\"", "status": 0, "rows": [["'one two'"], ["'one two'"], ["'one two'"], [""], [], [""]]},
  {"source": "export x; record \"${x@K}\"; record \"${x[@]@K}\"; record \"${x[*]@K}\"; record \"${x[3]@K}\"; record \"${@@K}\"; record \"${*@K}\"", "status": 0, "rows": [[""], [], [""], [""], [], [""]]},
  {"source": "export x; record \"${x@k}\"; record \"${x[@]@k}\"; record \"${x[*]@k}\"; record \"${x[3]@k}\"; record \"${@@k}\"; record \"${*@k}\"", "status": 0, "rows": [[""], [], [""], [""], [], [""]]},
  {"source": "declare -a x; record \"${x@K}\"; record \"${x[@]@K}\"; record \"${x[*]@K}\"; record \"${x[3]@K}\"; record \"${@@K}\"; record \"${*@K}\"", "status": 0, "rows": [[""], [], [""], [""], [], [""]]},
  {"source": "declare -a x; record \"${x@k}\"; record \"${x[@]@k}\"; record \"${x[*]@k}\"; record \"${x[3]@k}\"; record \"${@@k}\"; record \"${*@k}\"", "status": 0, "rows": [[""], [], [""], [""], [], [""]]},
  {"source": "x=(); record \"${x@K}\"; record \"${x[@]@K}\"; record \"${x[*]@K}\"; record \"${x[3]@K}\"; record \"${@@K}\"; record \"${*@K}\"", "status": 0, "rows": [[""], [], [""], [""], [], [""]]},
  {"source": "x=(); record \"${x@k}\"; record \"${x[@]@k}\"; record \"${x[*]@k}\"; record \"${x[3]@k}\"; record \"${@@k}\"; record \"${*@k}\"", "status": 0, "rows": [[""], [], [""], [""], [], [""]]},
  {"source": "x=(one \"two words\"); record \"${x@K}\"; record \"${x[@]@K}\"; record \"${x[*]@K}\"; record \"${x[3]@K}\"; record \"${@@K}\"; record \"${*@K}\"", "status": 0, "rows": [["'one'"], ["0 \"one\" 1 \"two words\""], ["0 \"one\" 1 \"two words\""], [""], [], [""]]},
  {"source": "x=(one \"two words\"); record \"${x@k}\"; record \"${x[@]@k}\"; record \"${x[*]@k}\"; record \"${x[3]@k}\"; record \"${@@k}\"; record \"${*@k}\"", "status": 0, "rows": [["'one'"], ["0", "one", "1", "two words"], ["0 one 1 two words"], [""], [], [""]]},
  {"source": "x=([3]=three [9]=\"nine words\"); record \"${x@K}\"; record \"${x[@]@K}\"; record \"${x[*]@K}\"; record \"${x[3]@K}\"; record \"${@@K}\"; record \"${*@K}\"", "status": 0, "rows": [[""], ["3 \"three\" 9 \"nine words\""], ["3 \"three\" 9 \"nine words\""], ["'three'"], [], [""]]},
  {"source": "x=([3]=three [9]=\"nine words\"); record \"${x@k}\"; record \"${x[@]@k}\"; record \"${x[*]@k}\"; record \"${x[3]@k}\"; record \"${@@k}\"; record \"${*@k}\"", "status": 0, "rows": [[""], ["3", "three", "9", "nine words"], ["3 three 9 nine words"], ["'three'"], [], [""]]},
  {"source": "declare -Ax x=([key]=value [\"a b\"]=\"two words\"); record \"${x@K}\"; record \"${x[@]@K}\"; record \"${x[*]@K}\"; record \"${x[3]@K}\"; record \"${@@K}\"; record \"${*@K}\"", "status": 0, "rows": [[""], ["key \"value\" \"a b\" \"two words\" "], ["key \"value\" \"a b\" \"two words\" "], [""], [], [""]]},
  {"source": "declare -Ax x=([key]=value [\"a b\"]=\"two words\"); record \"${x@k}\"; record \"${x[@]@k}\"; record \"${x[*]@k}\"; record \"${x[3]@k}\"; record \"${@@k}\"; record \"${*@k}\"", "status": 0, "rows": [[""], ["key", "value", "a b", "two words"], ["key value a b two words"], [""], [], [""]]},
  {"source": "set -- one \"two words\"; record \"${x@K}\"; record \"${x[@]@K}\"; record \"${x[*]@K}\"; record \"${x[3]@K}\"; record \"${@@K}\"; record \"${*@K}\"", "status": 0, "rows": [[""], [], [""], [""], ["'one'", "'two words'"], ["'one' 'two words'"]]},
  {"source": "set -- one \"two words\"; record \"${x@k}\"; record \"${x[@]@k}\"; record \"${x[*]@k}\"; record \"${x[3]@k}\"; record \"${@@k}\"; record \"${*@k}\"", "status": 0, "rows": [[""], [], [""], [""], ["'one'", "'two words'"], ["'one' 'two words'"]]},
  {"source": "x=([3]=\"one two\" [9]=nine); IFS=''; record \"${x[@]@K}\"; record ${x[@]@K}; record \"${x[*]@K}\"; saved=${x[@]@K}; record \"$saved\"", "status": 0, "rows": [["3 \"one two\" 9 \"nine\""], ["3 \"one two\" 9 \"nine\""], ["3 \"one two\" 9 \"nine\""], ["3 \"one two\" 9 \"nine\""]]},
  {"source": "x=([3]=\"one two\" [9]=nine); IFS=''; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [["3", "one two", "9", "nine"], ["3", "one two", "9", "nine"], ["3one two9nine"], ["3 one two 9 nine"]]},
  {"source": "x=([3]=\"one two\" [9]=nine); IFS=':'; record \"${x[@]@K}\"; record ${x[@]@K}; record \"${x[*]@K}\"; saved=${x[@]@K}; record \"$saved\"", "status": 0, "rows": [["3 \"one two\" 9 \"nine\""], ["3 \"one two\" 9 \"nine\""], ["3 \"one two\" 9 \"nine\""], ["3 \"one two\" 9 \"nine\""]]},
  {"source": "x=([3]=\"one two\" [9]=nine); IFS=':'; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [["3", "one two", "9", "nine"], ["3", "one two", "9", "nine"], ["3:one two:9:nine"], ["3:one two:9:nine"]]},
  {"source": "x=([3]=\"one two\" [9]=nine); IFS='e'; record \"${x[@]@K}\"; record ${x[@]@K}; record \"${x[*]@K}\"; saved=${x[@]@K}; record \"$saved\"", "status": 0, "rows": [["3 \"one two\" 9 \"nine\""], ["3 \"on", " two\" 9 \"nin", "\""], ["3 \"one two\" 9 \"nine\""], ["3 \"one two\" 9 \"nine\""]]},
  {"source": "x=([3]=\"one two\" [9]=nine); IFS='e'; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [["3", "one two", "9", "nine"], ["3", "on", " two", "9", "nin"], ["3eone twoe9enine"], ["3eone twoe9enine"]]},
  {"source": "x=([3]=\"one two\" [9]=nine); IFS=' '; record \"${x[@]@K}\"; record ${x[@]@K}; record \"${x[*]@K}\"; saved=${x[@]@K}; record \"$saved\"", "status": 0, "rows": [["3 \"one two\" 9 \"nine\""], ["3", "\"one", "two\"", "9", "\"nine\""], ["3 \"one two\" 9 \"nine\""], ["3 \"one two\" 9 \"nine\""]]},
  {"source": "x=([3]=\"one two\" [9]=nine); IFS=' '; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [["3", "one two", "9", "nine"], ["3", "one", "two", "9", "nine"], ["3 one two 9 nine"], ["3 one two 9 nine"]]},
  {"source": "declare -A x=([\"a b\"]=\"c:d\" [other]=é); IFS=''; record \"${x[@]@K}\"; record ${x[@]@K}; record \"${x[*]@K}\"; saved=${x[@]@K}; record \"$saved\"", "status": 0, "rows": [["\"a b\" \"c:d\" other \"é\" "], ["\"a b\" \"c:d\" other \"é\" "], ["\"a b\" \"c:d\" other \"é\" "], ["\"a b\" \"c:d\" other \"é\" "]]},
  {"source": "declare -A x=([\"a b\"]=\"c:d\" [other]=é); IFS=''; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [["a b", "c:d", "other", "é"], ["a b", "c:d", "other", "é"], ["a bc:dotheré"], ["a b c:d other é"]]},
  {"source": "declare -A x=([\"a b\"]=\"c:d\" [other]=é); IFS=':'; record \"${x[@]@K}\"; record ${x[@]@K}; record \"${x[*]@K}\"; saved=${x[@]@K}; record \"$saved\"", "status": 0, "rows": [["\"a b\" \"c:d\" other \"é\" "], ["\"a b\" \"c", "d\" other \"é\" "], ["\"a b\" \"c:d\" other \"é\" "], ["\"a b\" \"c:d\" other \"é\" "]]},
  {"source": "declare -A x=([\"a b\"]=\"c:d\" [other]=é); IFS=':'; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [["a b", "c:d", "other", "é"], ["a b", "c", "d", "other", "é"], ["a b:c:d:other:é"], ["a b:c:d:other:é"]]},
  {"source": "declare -A x=([\"a b\"]=\"c:d\" [other]=é); IFS='e'; record \"${x[@]@K}\"; record ${x[@]@K}; record \"${x[*]@K}\"; saved=${x[@]@K}; record \"$saved\"", "status": 0, "rows": [["\"a b\" \"c:d\" other \"é\" "], ["\"a b\" \"c:d\" oth", "r \"é\" "], ["\"a b\" \"c:d\" other \"é\" "], ["\"a b\" \"c:d\" other \"é\" "]]},
  {"source": "declare -A x=([\"a b\"]=\"c:d\" [other]=é); IFS='e'; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [["a b", "c:d", "other", "é"], ["a b", "c:d", "oth", "r", "é"], ["a bec:deothereé"], ["a bec:deothereé"]]},
  {"source": "declare -A x=([\"a b\"]=\"c:d\" [other]=é); IFS=' '; record \"${x[@]@K}\"; record ${x[@]@K}; record \"${x[*]@K}\"; saved=${x[@]@K}; record \"$saved\"", "status": 0, "rows": [["\"a b\" \"c:d\" other \"é\" "], ["\"a", "b\"", "\"c:d\"", "other", "\"é\""], ["\"a b\" \"c:d\" other \"é\" "], ["\"a b\" \"c:d\" other \"é\" "]]},
  {"source": "declare -A x=([\"a b\"]=\"c:d\" [other]=é); IFS=' '; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [["a b", "c:d", "other", "é"], ["a", "b", "c:d", "other", "é"], ["a b c:d other é"], ["a b c:d other é"]]},
  {"source": "set -- one \"two words\"; IFS=''; record \"${@@K}\"; record ${@@K}; record \"${*@K}\"; saved=${@@K}; record \"$saved\"", "status": 0, "rows": [["'one'", "'two words'"], ["'one'", "'two words'"], ["'one''two words'"], ["'one' 'two words'"]]},
  {"source": "set -- one \"two words\"; IFS=''; record \"${@@k}\"; record ${@@k}; record \"${*@k}\"; saved=${@@k}; record \"$saved\"", "status": 0, "rows": [["'one'", "'two words'"], ["'one'", "'two words'"], ["'one''two words'"], ["'one' 'two words'"]]},
  {"source": "set -- one \"two words\"; IFS=':'; record \"${@@K}\"; record ${@@K}; record \"${*@K}\"; saved=${@@K}; record \"$saved\"", "status": 0, "rows": [["'one'", "'two words'"], ["'one'", "'two words'"], ["'one':'two words'"], ["'one':'two words'"]]},
  {"source": "set -- one \"two words\"; IFS=':'; record \"${@@k}\"; record ${@@k}; record \"${*@k}\"; saved=${@@k}; record \"$saved\"", "status": 0, "rows": [["'one'", "'two words'"], ["'one'", "'two words'"], ["'one':'two words'"], ["'one':'two words'"]]},
  {"source": "set -- one \"two words\"; IFS='e'; record \"${@@K}\"; record ${@@K}; record \"${*@K}\"; saved=${@@K}; record \"$saved\"", "status": 0, "rows": [["'one'", "'two words'"], ["'on", "'", "'two words'"], ["'one'e'two words'"], ["'one'e'two words'"]]},
  {"source": "set -- one \"two words\"; IFS='e'; record \"${@@k}\"; record ${@@k}; record \"${*@k}\"; saved=${@@k}; record \"$saved\"", "status": 0, "rows": [["'one'", "'two words'"], ["'on", "'", "'two words'"], ["'one'e'two words'"], ["'one'e'two words'"]]},
  {"source": "set -- one \"two words\"; IFS=' '; record \"${@@K}\"; record ${@@K}; record \"${*@K}\"; saved=${@@K}; record \"$saved\"", "status": 0, "rows": [["'one'", "'two words'"], ["'one'", "'two", "words'"], ["'one' 'two words'"], ["'one' 'two words'"]]},
  {"source": "set -- one \"two words\"; IFS=' '; record \"${@@k}\"; record ${@@k}; record \"${*@k}\"; saved=${@@k}; record \"$saved\"", "status": 0, "rows": [["'one'", "'two words'"], ["'one'", "'two", "words'"], ["'one' 'two words'"], ["'one' 'two words'"]]},
  {"source": "set -u; record \"${missing@K}\"", "status": 127, "rows": []},
  {"source": "x=(one); set -u; record \"${x[3]@k}\"", "status": 127, "rows": []},
  {"source": "declare -a x; set -u; record \"${x[@]@K}\" \"${x[@]@k}\"", "status": 0, "rows": [[]]},
  {"source": "x=(); set -u; record \"${x[@]@K}\" \"${x[@]@k}\"", "status": 0, "rows": [[]]},
  {"source": "ref=missing; set -u; record \"${!ref@K}\"", "status": 127, "rows": []},
  {"source": "x=(one two); i=0; record \"${x[i++]@K}\" \"${x[i++]@k}\" \"$i\"", "status": 0, "rows": [["'one'", "'two'", "2"]]},
  {"source": "value=one; ref=value; refs=(value); record \"${!ref@K}\" \"${!refs[@]@k}\"", "status": 0, "rows": [["'one'", "'one'"]]},
  {"source": "set -- one \"two words\"; ref=@; IFS=:; record \"${!ref@K}\" \"${!ref@k}\"; IFS=; record \"${!ref@K}\" \"${!ref@k}\"", "status": 0, "rows": [["'one' 'two words'", "'one' 'two words'"], ["'one'", "'two words'", "'one'", "'two words'"]]},
  {"source": "set --; record \"${!@@K}\" \"${!1@k}\"", "status": 0, "rows": [["", ""]]},

];

for (const fixture of fixtures) test('key transform checkpoint recovery: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 800 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.deepEqual(rows, fixture.rows);
  } finally { await fs.destroy(); }
});

test('key transform input metadata survives signals and rejects malformed continuations', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    for (const operator of ['K', 'k']) {
      const source = `x=([3]=three [9]=nine); trap 'unset x; x=changed' USR1; record "\${x[@]@${operator}}"; record "$x"`;
      let execution = new DurableExecution(source, { fs, commands }), signalled = false;
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'before-parameter-transform' && !signalled) {
          const snapshot = execution.snapshot();
          for (const mutation of ['kind', 'missing', 'duplicate', 'order', 'empty', 'phase', 'version']) {
            const state = JSON.parse(snapshot), frame = state.frames.at(-1);
            if (mutation === 'kind') frame.arrayTransform.kind = 'scalar';
            if (mutation === 'missing') delete frame.arrayTransform.keys;
            if (mutation === 'duplicate') frame.arrayTransform.keys = ['3', '3'];
            if (mutation === 'order') frame.arrayTransform.keys = ['9', '3'];
            if (mutation === 'empty') frame.arrayTransform.keys = [];
            if (mutation === 'phase') frame.phase = 'removed';
            if (mutation === 'version') state.version = 79;
            assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
          }
          execution.deliverSignal('USR1'); signalled = true;
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
      assert.deepEqual(rows.splice(0), [operator === 'K' ? ['3 "three" 9 "nine"'] : ['3', 'three', '9', 'nine'], ['changed']]);
    }
  } finally { await fs.destroy(); }
});

test('raw key-value transforms charge retained output against the cumulative work ceiling', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=("' + 'x'.repeat(5000) + '"); saved=${x[@]@k}';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-parameter-transform') assert.notEqual(execution.executionState, 'finished');
    const snapshot = execution.snapshot();
    const limited = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: JSON.parse(snapshot).patternSteps + 64 } });
    await assert.rejects(limited.step(), /Pattern work limit/);
  } finally { await fs.destroy(); }
});

test('key transforms preserve raw bytes and quoting through eval and command substitutions', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  let calls = 0;
  const raw = [255, 195, 169, 128, 39];
  const commands = new CommandRegistry([
    { name: 'raw', execute: async context => { calls++; await context.stdout.write(Uint8Array.from(raw)); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
  ]);
  const source = 'value=$(raw); declare -A x=(["$value"]="$value"); record "${x[@]@k}"; saved=${x[@]@K}; eval "record $saved"; LC_ALL=C; saved=${x[@]@K}; eval "record $saved"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    assert.deepEqual(rows, [[raw, raw], [raw, raw], [raw, raw]]);
  } finally { await fs.destroy(); }
});

test('transform assignment separators use a byte in C and POSIX locales', async () => {
  const fixtures = [
    {"source": "LC_ALL=C; x=([3]=$'\\xc3\\xa9\\xff' [9]='one two'); IFS='é'; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [[[51], [195, 169, 255], [57], [111, 110, 101, 32, 116, 119, 111]], [[51], [], [], [255], [57], [111, 110, 101, 32, 116, 119, 111]], [[51, 195, 195, 169, 255, 195, 57, 195, 111, 110, 101, 32, 116, 119, 111]], [[51, 195, 195, 169, 255, 195, 57, 195, 111, 110, 101, 32, 116, 119, 111]]]},
    {"source": "LC_ALL=C; declare -A x=([$'\\xc3\\xa9\\xff']=$'\\xfe\\xc3\\xa9' [other]='two words'); IFS='é'; record \"${x[@]@k}\"; record ${x[@]@k}; record \"${x[*]@k}\"; saved=${x[@]@k}; record \"$saved\"", "status": 0, "rows": [[[195, 169, 255], [254, 195, 169], [111, 116, 104, 101, 114], [116, 119, 111, 32, 119, 111, 114, 100, 115]], [[], [], [255], [254], [], [], [111, 116, 104, 101, 114], [116, 119, 111, 32, 119, 111, 114, 100, 115]], [[195, 169, 255, 195, 254, 195, 169, 195, 111, 116, 104, 101, 114, 195, 116, 119, 111, 32, 119, 111, 114, 100, 115]], [[195, 169, 255, 195, 254, 195, 169, 195, 111, 116, 104, 101, 114, 195, 116, 119, 111, 32, 119, 111, 114, 100, 115]]]},
    {"source": "LC_ALL=C; IFS=é; set -- one two; q=${@@Q}; a=${@@a}; A=${@@A}; k=${@@k}; K=${@@K}; record \"$q\" \"$a\" \"$A\" \"$k\" \"$K\"", "status": 0, "rows": [[[39, 111, 110, 101, 39, 195, 39, 116, 119, 111, 39], [195], [115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 39, 195, 39, 116, 119, 111, 39], [39, 111, 110, 101, 39, 195, 39, 116, 119, 111, 39], [39, 111, 110, 101, 39, 195, 39, 116, 119, 111, 39]]]},
    {"source": "LC_ALL=POSIX; IFS=é; set -- one two; q=${@@Q}; a=${@@a}; A=${@@A}; k=${@@k}; K=${@@K}; record \"$q\" \"$a\" \"$A\" \"$k\" \"$K\"", "status": 0, "rows": [[[39, 111, 110, 101, 39, 195, 39, 116, 119, 111, 39], [195], [115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 39, 195, 39, 116, 119, 111, 39], [39, 111, 110, 101, 39, 195, 39, 116, 119, 111, 39], [39, 111, 110, 101, 39, 195, 39, 116, 119, 111, 39]]]},
];
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.deepEqual(rows.splice(0), fixture.rows, fixture.source);
    }
  } finally { await fs.destroy(); }
});
