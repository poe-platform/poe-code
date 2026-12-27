import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  { initial: 'declare -A arr=([old]=old)', mutation: 'unset arr; arr=(signal)', target: 'arr[slot]', boundary: 'array', error: 'arr[slot]: cannot convert indexed to associative array\narr[slot]: cannot assign fd to variable\n', array: 'declare -a arr=([0]="signal")\n', counter: '0' },
  { initial: 'arr=(old)', mutation: 'unset arr; declare -A arr=([slot]=signal)', target: 'arr[0]', boundary: 'array', error: 'arr[0]: cannot convert associative to indexed array\narr[0]: cannot assign fd to variable\n', array: 'declare -A arr=([slot]="signal" )\n', counter: '0' },
  { initial: 'declare -A arr=([old]=old); declare -n ref=arr', mutation: 'unset arr; arr=(signal)', target: 'ref[slot]', boundary: 'array', error: 'ref[slot]: cannot convert indexed to associative array\nref[slot]: cannot assign fd to variable\n', array: 'declare -a arr=([0]="signal")\n', counter: '0' },
  { initial: 'arr=(old); declare -n ref=arr', mutation: 'unset arr; declare -A arr=([slot]=signal)', target: 'ref[i++]', boundary: 'arithmetic', error: 'ref[i++]: cannot convert associative to indexed array\nref[i++]: cannot assign fd to variable\n', array: 'declare -A arr=([slot]="signal" )\n', counter: '1' },
  { initial: 'arr=(old)', mutation: 'unset arr; declare -A arr=([slot]=signal)', target: 'arr[i++]', boundary: 'arithmetic', error: 'arr[i++]: cannot convert associative to indexed array\narr[i++]: cannot assign fd to variable\n', array: 'declare -A arr=([slot]="signal" )\n', counter: '1' },
  { initial: 'arr=(old)', mutation: 'unset arr; declare -A arr=([slot]=signal)', target: 'arr[-1+i++*0]', boundary: 'arithmetic', error: 'arr[-1+i++*0]: bad array subscript\narr[-1+i++*0]: cannot assign fd to variable\n', array: 'declare -A arr=([slot]="signal" )\n', counter: '1' },
  { initial: "arr=(old); declare -n ref='arr[i++]'", mutation: 'unset arr; declare -A arr=([slot]=signal)', target: 'ref', boundary: 'arithmetic', error: 'arr[i++]: cannot convert associative to indexed array\nref: cannot assign fd to variable\n', array: 'declare -A arr=([slot]="signal" )\n', counter: '1' },
  { initial: "arr=(old); declare -n ref='arr[-1+i++*0]'", mutation: 'unset arr; declare -A arr=([slot]=signal)', target: 'ref', boundary: 'arithmetic', error: 'arr[-1+i++*0]: bad array subscript\nref: cannot assign fd to variable\n', array: 'declare -A arr=([slot]="signal" )\n', counter: '1' },
  { initial: 'declare -ai arr=(5)', mutation: 'unset arr; declare -A arr=([slot]=signal)', target: 'arr[i++]', boundary: 'arithmetic', error: 'arr[i++]: cannot convert associative to indexed array\narr[i++]: cannot assign fd to variable\n', array: 'declare -A arr=([slot]="signal" )\n', counter: '1' },
];

for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`descriptor type change ${index}, restore=${restore}`, async () => {
  const source = `trap '${fixture.mutation}' USR1; i=0; ${fixture.initial}; : {${fixture.target}}<<< text; printf 'status:%s,i:%s|' "$?" "$i"; declare -p arr`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && (fixture.boundary === 'array' ? event.kind === 'before-array-assignment' && event.value === '10' : event.kind === 'before-arithmetic-assignment' && event.name === 'i')) { execution.deliverSignal('USR1'); interrupted = true; }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), `status:1,i:${fixture.counter}|${fixture.array}`);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.error);
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.fds['10'], undefined); assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {});
  } finally { await fs.destroy(); }
});
