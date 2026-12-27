import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const cases: [string, string[][]][] = [
  ['shopt -s nocasematch; [[ ſ =~ (S) ]]; record "$?" "${BASH_REMATCH[@]}"', [['0', 'ſ', 'ſ']]],
  ['shopt -s nocasematch; [[ ς =~ (Σ) ]]; record "$?" "${BASH_REMATCH[@]}"', [['0', 'ς', 'ς']]],
  ['shopt -s nocasematch; [[ İ =~ (i) ]]; record "$?" "${BASH_REMATCH[@]}"', [['1']]],
  ['shopt -s nocasematch; [[ K =~ (k) ]]; record "$?" "${BASH_REMATCH[@]}"', [['1']]],
  ['shopt -s nocasematch; [[ a =~ ([[:upper:]]) ]]; record "$?" "${BASH_REMATCH[@]}"', [['0', 'a', 'a']]],
  ['shopt -s nocasematch; [[ ſ == S ]]; record "$?"; [[ ς == Σ ]]; record "$?"; [[ İ == i ]]; record "$?"', [['1'], ['1'], ['0']]],
  ['shopt -s nocasematch; [[ abc =~ (A)(B) ]]; record "$?" "${BASH_REMATCH[@]}"', [['0', 'ab', 'a', 'b']]],
  ['shopt -s nocasematch; [[ a == [[:upper:]] ]]; record "$?"; [[ A == [[:lower:]] ]]; record "$?"; [[ a == [A-Z] ]]; record "$?"', [['1'], ['1'], ['0']]],
  ['shopt -s nocasematch; for c in Z z A a _; do [[ $c == [Z-a] ]]; record "$c" "$?"; done', [['Z', '1'], ['z', '1'], ['A', '1'], ['a', '1'], ['_', '1']]],
  ['shopt -s nocasematch; for c in K k K S s ſ; do [[ $c == [A-Z] ]]; record "$c" "$?"; done', [['K', '0'], ['k', '0'], ['K', '0'], ['S', '0'], ['s', '0'], ['ſ', '1']]],
  ['shopt -s nocasematch; x=AbA; record "${x/a/X}" "${x//a/X}" "${x#a}" "${x%a}" "${x^^[a]}"', [['XbA', 'XbX', 'AbA', 'AbA', 'AbA']]],
  ['shopt -s nocasematch; [[ a == "A" ]]; record "$?"; case a in A) record case;; esac; [[ a == @(B|A) ]]; record "$?"', [['0'], ['case'], ['0']]],
  ['shopt -s nocasematch; (shopt -u nocasematch; [[ a == A ]]; record child "$?"); [[ a == A ]]; record parent "$?"; value=$(shopt -u nocasematch); [[ a == A ]]; record parent "$?"', [['child', '1'], ['parent', '0'], ['parent', '0']]],
  ['shopt -s nocasematch; f() { shopt -u nocasematch; }; f; [[ a == A ]]; record "$?"', [['1']]],
  ['shopt -s nocasematch; { shopt -u nocasematch; [[ a == A ]]; record left "$?"; } | :; [[ a == A ]]; record parent "$?"', [['left', '1'], ['parent', '0']]],
  ['shopt -q nocasematch; record "$?"; shopt -sq nocasematch; record "$?"; shopt -q nocasematch; record "$?"; shopt -qu nocasematch; record "$?"', [['1'], ['0'], ['0'], ['0']]],
  ['shopt -su nocasematch; record "$?"; shopt -q nocasematch; record "$?"', [['1'], ['1']]],
  ['shopt -s badoption nocasematch; record "$?"; shopt -q nocasematch; record "$?"; shopt -so badoption pipefail; record "$?"; shopt -qo pipefail; record "$?"', [['1'], ['0'], ['0'], ['0']]],
  ['LC_ALL=C; shopt -s nocasematch; [[ K == k ]]; record "$?"; [[ A == a ]]; record "$?"; LC_ALL=C.UTF-8; [[ K == k ]]; record "$?"', [['1'], ['0'], ['0']]],
];

for (const [source, expected] of cases) test('case-insensitive matching retains option state: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands, env: { LC_ALL: 'C.UTF-8' } });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, expected);
  } finally { await fs.destroy(); }
});

test('shopt prints named states and reusable option commands through checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'shopt -p nocasematch; shopt nocasematch; shopt -s nocasematch; shopt -p nocasematch; shopt -op pipefail braceexpand; shopt -o pipefail braceexpand';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'shopt -u nocasematch\nnocasematch    \toff\nshopt -s nocasematch\nset +o pipefail\nset -o braceexpand\npipefail       \toff\nbraceexpand    \ton\n');
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.result.exitCode, 1);
  } finally { await fs.destroy(); }
});

test('case-insensitive matching preserves malformed bytes and original captures', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = "shopt -s nocasematch; x=$'A\\xffk'; p=$'a\\xffK'; [[ $x == $p ]]; record \"$?\"; [[ $x =~ $p ]]; record \"$?\" \"${BASH_REMATCH[@]}\"; x=$'A\\xffK'; record \"${x//[ak]/X}\"";
  let execution = new DurableExecution(source, { fs, commands, env: { LC_ALL: 'C.UTF-8' } });
  try {
    for (let count = 0; count < 450 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[[48]], [[48], [65, 255, 107]], [[88, 255, 226, 132, 170]]]);
  } finally { await fs.destroy(); }
});
