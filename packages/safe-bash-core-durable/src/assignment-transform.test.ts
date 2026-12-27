import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {"source": "record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [[""], [], [""], [""], [""]], "status": 0},
  {"source": "x=; record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [["x=''"], ["x=''"], ["x=''"], ["x=''"], [""]], "status": 0},
  {"source": "x='one two'; record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [["x='one two'"], ["x='one two'"], ["x='one two'"], ["x='one two'"], [""]], "status": 0},
  {"source": "declare x; record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [[""], [], [""], [""], [""]], "status": 0},
  {"source": "export x; record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [["declare -x x"], ["declare -x x"], ["declare -x x"], ["declare -x x"], ["declare -x x"]], "status": 0},
  {"source": "export x=value; record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [["declare -x x='value'"], ["declare -x x='value'"], ["declare -x x='value'"], ["declare -x x='value'"], ["declare -x x"]], "status": 0},
  {"source": "declare -a x; record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [["declare -a x"], ["declare", "-a", "x"], ["declare -a x"], ["declare -a x"], ["declare -a x"]], "status": 0},
  {"source": "x=(); record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [["declare -a x"], ["declare", "-a", "x=()"], ["declare -a x=()"], ["declare -a x"], ["declare -a x"]], "status": 0},
  {"source": "x=(one two); record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [["declare -a x='one'"], ["declare", "-a", "x=([0]=\"one\" [1]=\"two\")"], ["declare -a x=([0]=\"one\" [1]=\"two\")"], ["declare -a x='one'"], ["declare -a x"]], "status": 0},
  {"source": "x=([3]=three); record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [["declare -a x"], ["declare", "-a", "x=([3]=\"three\")"], ["declare -a x=([3]=\"three\")"], ["declare -a x"], ["declare -a x='three'"]], "status": 0},
  {"source": "declare -A x=([key]=value [other]=\"two words\"); record \"${x@A}\"; record \"${x[@]@A}\"; record \"${x[*]@A}\"; record \"${x[0]@A}\"; record \"${x[3]@A}\"", "rows": [["declare -A x"], ["declare", "-A", "x=([key]=\"value\" [other]=\"two words\" )"], ["declare -A x=([key]=\"value\" [other]=\"two words\" )"], ["declare -A x"], ["declare -A x"]], "status": 0},
  {"source": "set -- one \"two words\"; record \"${@@A}\" \"${*@A}\" \"${1@A}\" \"${2@A}\" \"${?@A}\" \"${#@A}\" \"${0@A}\"", "rows": [["set", "--", "'one'", "'two words'", "set -- 'one' 'two words'", "", "", "", "", ""]], "status": 0},
  {"source": "set --; record \"${@@A}\" \"${*@A}\" \"${1@A}\"", "rows": [["", ""]], "status": 0},
  {"source": "x=(one two); IFS=:; record \"${x[@]@A}\" \"${x[*]@A}\"; v=${x[@]@A}; record \"$v\"; v=\"${x[*]@A}\"; record \"$v\"", "rows": [["declare -a x=([0]=\"one\" [1]=\"two\")", "declare -a x=([0]=\"one\" [1]=\"two\")"], ["declare -a x=([0]=\"one\" [1]=\"two\")"], ["declare -a x=([0]=\"one\" [1]=\"two\")"]], "status": 0},
  {"source": "x=(one two); IFS=; record \"${x[@]@A}\" \"${x[*]@A}\"; v=${x[@]@A}; record \"$v\"", "rows": [["declare", "-a", "x=([0]=\"one\" [1]=\"two\")", "declare -a x=([0]=\"one\" [1]=\"two\")"], ["declare -a x=([0]=\"one\" [1]=\"two\")"]], "status": 0},
  {"source": "x=(one two); record pre\"${x[@]@A}\"post; record ${x[@]@A}", "rows": [["predeclare", "-a", "x=([0]=\"one\" [1]=\"two\")post"], ["declare", "-a", "x=([0]=\"one\"", "[1]=\"two\")"]], "status": 0},
  {"source": "declare -A x=([\"a b\"]=\"two words\"); record \"${x[a b]@A}\"", "rows": [["declare -A x='two words'"]], "status": 0},
  {"source": "export value=one; ref=value; record \"${!ref@A}\"; refs=(value); record \"${!refs[@]@A}\"", "rows": [["declare -x value='one'"], ["declare -x value='one'"]], "status": 0},
  {"source": "set -- one \"two words\"; ref=@; record \"${!ref@A}\"; ref=\"*\"; record \"${!ref@A}\"", "rows": [["set", "--", "'one'", "'two words'"], ["set -- 'one' 'two words'"]], "status": 0},
  {"source": "export x; set -u; record \"${x@A}\"", "rows": [], "status": 127},
  {"source": "declare -a x; set -u; record \"${x[@]@A}\"", "rows": [["declare", "-a", "x"]], "status": 0},
  {"source": "x=(); set -u; record \"${x[*]@A}\"", "rows": [["declare -a x=()"]], "status": 0},
  {"source": "x=('one two' three); IFS=' '; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["declare", "-a", "x=([0]=\"one two\" [1]=\"three\")"], ["declare", "-a", "x=([0]=\"one", "two\"", "[1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "x=('one two' three); IFS=':'; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "x=('one two' three); IFS='e'; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["d", "clar", " -a x=([0]=\"one two\" [1]=\"three\")"], ["d", "clar", " -a x=([0]=\"on", " two\" [1]=\"thr", "", "\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "x=('one two' three); IFS='a'; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["decl", "re -", " x=([0]=\"one two\" [1]=\"three\")"], ["decl", "re -", " x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "x=('one two' three); IFS='='; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["declare -a x", "([0]=\"one two\" [1]=\"three\")"], ["declare -a x", "([0]", "\"one two\" [1]", "\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "x=('one two' three); IFS=' -'; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["declare", "a", "x=([0]=\"one two\" [1]=\"three\")"], ["declare", "a", "x=([0]=\"one", "two\"", "[1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "x=('one two' three); IFS=''; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["declare", "-a", "x=([0]=\"one two\" [1]=\"three\")"], ["declare", "-a", "x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "x=('one two' three); IFS='x'; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["declare -a ", "=([0]=\"one two\" [1]=\"three\")"], ["declare -a ", "=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "x=('one two' three); IFS='\t'; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "x=('one two' three); IFS='d:'; record \"${x[@]@A}\"; record ${x[@]@A}; record \"${x[*]@A}\"; y=${x[@]@A}; record \"$y\"", "rows": [["", "eclare -a x=([0]=\"one two\" [1]=\"three\")"], ["", "eclare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"], ["declare -a x=([0]=\"one two\" [1]=\"three\")"]], "status": 0},
  {"source": "set -- one \"two words\"; ref=@; IFS=:; record \"${!ref@A}\"; saved=${!ref@A}; record \"$saved\"; ref=\"*\"; record \"${!ref@A}\"", "status": 0, "rows": [["set -- 'one' 'two words'"], ["set -- 'one' 'two words'"], ["set -- 'one' 'two words'"]]},
  {"source": "set -- one \"two words\"; ref=@; IFS=; record \"${!ref@A}\"; saved=${!ref@A}; record \"$saved\"; ref=\"*\"; record \"${!ref@A}\"", "status": 0, "rows": [["set", "--", "'one'", "'two words'"], ["set -- 'one' 'two words'"], ["set -- 'one' 'two words'"]]},
  {"source": "x=(one two); ref=x; record \"${!ref@A}\"; i=0; record \"${x[i++]@A}\" \"$i\"", "status": 0, "rows": [["declare -a x='one'"], ["declare -a x='one'", "1"]]},
  {"source": "set --; record \"${!@@A}\"; set -- value; value=one; record \"${!@@A}\"; set --; record \"${!1@A}\"", "status": 0, "rows": [[""], ["value='one'"], [""]]},
  {"source": "x=$'a\\nb\\t\\xff'; record \"${x@A}\"; x=([3]=\"$x\"); record \"${x[@]@A}\"; LC_ALL=C; record \"${x[@]@A}\"", "status": 0, "rows": [["x=$'a\\nb\\t\\377'"], ["declare", "-a", "x=([3]=$'a\\nb\\t\\377')"], ["declare", "-a", "x=([3]=$'a\\nb\\t\\377')"]]},
  {"source": "x=(\"one two\" \"\"); IFS=:; record \"${x[@]@A}\"; unset x; record pre\"${x[@]@A}\"post", "status": 0, "rows": [["declare -a x=([0]=\"one two\" [1]=\"\")"], ["prepost"]]},

];

for (const fixture of fixtures) test('assignment transform checkpoint recovery: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 900 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.deepEqual(rows, fixture.rows);
  } finally { await fs.destroy(); }
});

test('assignment transforms retain selected keys, values and attributes across signal mutation', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `declare -ax x=([3]=three [9]=nine); trap 'unset x; x=changed' USR1; record "\${x[@]@A}"; record "\${x@A}"`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 550 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-parameter-transform' && !signalled) {
        const snapshot = execution.snapshot();
        for (const mutation of ['keys', 'missingkeys', 'duplicate', 'order', 'attribute', 'vector', 'phase', 'version']) {
          const state = JSON.parse(snapshot), frame = state.frames.at(-1);
          if (mutation === 'keys') frame.declaration.keys = ['3'];
          if (mutation === 'missingkeys') delete frame.declaration.keys;
          if (mutation === 'duplicate') frame.declaration.keys = ['3', '3'];
          if (mutation === 'order') frame.declaration.keys = ['9', '3'];
          if (mutation === 'attribute') frame.declaration.attributes = 'rax';
          if (mutation === 'vector') frame.declaration.vector = false;
          if (mutation === 'phase') frame.phase = 'enter';
          if (mutation === 'version') state.version = 78;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
        }
        const limited = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: JSON.parse(snapshot).patternSteps } });
        await assert.rejects(limited.step(), /Pattern work limit/);
        assert.deepEqual(rows, []);
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.deepEqual(rows, [['declare', '-ax', 'x=([3]="three" [9]="nine")'], ["x='changed'"]]);
  } finally { await fs.destroy(); }
});

test('assignment transform snapshots reject a vector on a scalar selection and incomplete inputs', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=value; result=${x@A}';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-parameter-transform') { assert.notEqual(execution.executionState, 'finished'); }
    for (const mutation of ['vector', 'empty']) {
      const state = JSON.parse(execution.snapshot()), frame = state.frames.at(-1);
      if (mutation === 'vector') frame.declaration.vector = true;
      if (mutation === 'empty') frame.operands = [];
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test('assignment transforms preserve positional IFS joins and multibyte field boundaries', async () => {
  const fixtures = [
    {"source": "set -- \"one two\" \"\" é; IFS=''; record \"${@@A}\"; record ${@@A}; record \"${*@A}\"; v=\"${@@A}\"; record \"$v\"; v=${*@A}; record \"$v\"", "status": 0, "rows": [[[115, 101, 116], [45, 45], [39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116], [45, 45], [39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 39, 39, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 32, 39, 39, 32, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 39, 39, 39, 195, 169, 39]]]},
    {"source": "set -- \"one two\" \"\" é; IFS=' '; record \"${@@A}\"; record ${@@A}; record \"${*@A}\"; v=\"${@@A}\"; record \"$v\"; v=${*@A}; record \"$v\"", "status": 0, "rows": [[[115, 101, 116], [45, 45], [39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116], [45, 45], [39, 111, 110, 101], [116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 32, 39, 39, 32, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 32, 39, 39, 32, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 32, 39, 39, 32, 39, 195, 169, 39]]]},
    {"source": "set -- \"one two\" \"\" é; IFS=':'; record \"${@@A}\"; record ${@@A}; record \"${*@A}\"; v=\"${@@A}\"; record \"$v\"; v=${*@A}; record \"$v\"", "status": 0, "rows": [[[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 58, 39, 39, 58, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 58, 39, 39, 58, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 58, 39, 39, 58, 39, 195, 169, 39]]]},
    {"source": "set -- \"one two\" \"\" é; IFS='e'; record \"${@@A}\"; record ${@@A}; record \"${*@A}\"; v=\"${@@A}\"; record \"$v\"; v=${*@A}; record \"$v\"", "status": 0, "rows": [[[115], [116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115], [116, 32, 45, 45, 32, 39, 111, 110], [32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 101, 39, 39, 101, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 101, 39, 39, 101, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 101, 39, 39, 101, 39, 195, 169, 39]]]},
    {"source": "set -- \"one two\" \"\" é; IFS='='; record \"${@@A}\"; record ${@@A}; record \"${*@A}\"; v=\"${@@A}\"; record \"$v\"; v=${*@A}; record \"$v\"", "status": 0, "rows": [[[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 61, 39, 39, 61, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 61, 39, 39, 61, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 61, 39, 39, 61, 39, 195, 169, 39]]]},
    {"source": "set -- \"one two\" \"\" é; IFS='é'; record \"${@@A}\"; record ${@@A}; record \"${*@A}\"; v=\"${@@A}\"; record \"$v\"; v=${*@A}; record \"$v\"", "status": 0, "rows": [[[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195], [39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39], [39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 195, 169, 39, 39, 195, 169, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 195, 169, 39, 39, 195, 169, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 195, 169, 39, 39, 195, 169, 39, 195, 169, 39]]]},
    {"source": "set -- \"one two\" \"\" é; IFS='\t'; record \"${@@A}\"; record ${@@A}; record \"${*@A}\"; v=\"${@@A}\"; record \"$v\"; v=${*@A}; record \"$v\"", "status": 0, "rows": [[[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39], [39, 39], [39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 9, 39, 39, 9, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 9, 39, 39, 9, 39, 195, 169, 39]], [[115, 101, 116, 32, 45, 45, 32, 39, 111, 110, 101, 32, 116, 119, 111, 39, 9, 39, 39, 9, 39, 195, 169, 39]]]},
];
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows.splice(0), fixture.rows, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('assignment transforms round-trip byte values and associative keys through eval without repeating substitutions', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  let calls = 0;
  const raw = [255, 195, 169, 128, 39, 10];
  const commands = new CommandRegistry([
    { name: 'raw', execute: async context => { calls++; await context.stdout.write(Uint8Array.from(raw)); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 }; } },
  ]);
  const source = 'x=$(raw); scalar=${x@A}; unset x; eval "$scalar"; record "$x"; declare -A array=(["$x"]="$x"); saved=${array[@]@A}; unset array; eval "$saved"; record "${!array[@]}" "${array[@]}"; LC_ALL=C; saved=${array[@]@A}; unset array; eval "$saved"; record "${array[@]}"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 800 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    const value = raw.slice(0, -1);
    assert.deepEqual(rows, [[value], [value, value], [value]]);
  } finally { await fs.destroy(); }
});

test('assignment transforms preserve command-prefix flags and scoped binding names', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=one; f() { record "$saved"; }; x=temporary saved=${x@A} f; x=temporary saved=${x@A}; record "$saved"; export x; g() { local -a x=(first second); ref=x; record "${!ref@A}" "${x[@]@A}"; }; g; record "${x@A}"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [["declare -x x='temporary'"], ["x='temporary'"], ["declare -ax x='first'", 'declare', '-ax', 'x=([0]="first" [1]="second")'], ["declare -x x='temporary'"]]);
  } finally { await fs.destroy(); }
});

test('assignment transforms render dynamic function results through partially written pipes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `eval 'f() { saved=\${x[@]@A}; declare -p saved; }'; x=(one two); f | while IFS= read -r line; do declare -p line; done`;
  let partial = false;
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot();
      const state = JSON.parse(snapshot);
      partial ||= Object.values(state.tasks).some(task => (task as { writes: { offset: number; bytes: number[] }[] }).writes.some(write => write.offset > 0 && write.offset < write.bytes.length));
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(partial, true);
    assert.ok(new TextDecoder().decode(execution.result.stdout).includes('declare -a x='));
  } finally { await fs.destroy(); }
});
