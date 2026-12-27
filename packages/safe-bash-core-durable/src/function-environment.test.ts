import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {
    "source": "f(){ :; }",
    "body": "() {  :\n}",
    "status": 0
  },
  {
    "source": "f(){ echo one; echo two; }",
    "body": "() {  echo one;\n echo two\n}",
    "status": 0
  },
  {
    "source": "f(){ if :; then echo yes; else echo no; fi; }",
    "body": "() {  if :; then\n echo yes;\n else\n echo no;\n fi\n}",
    "status": 0
  },
  {
    "source": "f(){ for x in a b; do echo \"$x\"; done; }",
    "body": "() {  for x in a b;\n do\n echo \"$x\";\n done\n}",
    "status": 0
  },
  {
    "source": "f()( echo child )",
    "body": "() {  ( echo child )\n}",
    "status": 0
  },
  {
    "source": "f(){ echo a; } >out",
    "body": "() {  echo a\n} > out",
    "status": 0
  },
  {
    "source": "f(){ cat <<EOF\nhello\nEOF\n}",
    "body": "() {  cat <<EOF\nhello\nEOF\n\n}",
    "status": 0
  },
  {
    "source": "f(){ g(){ echo nested; }; g; }",
    "body": "() {  function g () \n { \n echo nested\n };\n g\n}",
    "status": 0
  },
  {
    "source": "f(){ a=(one two); [[ a == a ]] && echo match; }",
    "body": "() {  a=(one two);\n [[ a == a ]] && echo match\n}",
    "status": 0
  },
  {
    "source": "f(){ case \"$1\" in a|b) echo yes;; *) :;; esac; }",
    "body": "() {  case \"$1\" in \n a | b)\n echo yes\n ;;\n *)\n :\n ;;\n esac\n}",
    "status": 0
  },
  {
    "source": "f(){ while :; do break; done; }",
    "body": "() {  while :; do\n break;\n done\n}",
    "status": 0
  },
  {
    "source": "f(){ :; } <<EOF\nhello\nEOF\n",
    "body": "() {  :\n} <<EOF\nhello\nEOF\n",
    "status": 0
  },
  {
    "source": "f(){ { echo nested; }; echo last; }",
    "body": "() {  { \n echo nested\n };\n echo last\n}",
    "status": 0
  },
  {
    "source": "f(){ if :; then if :; then :; fi; fi; }",
    "body": "() {  if :; then\n if :; then\n :;\n fi;\n fi\n}",
    "status": 0
  },
  {
    "source": "f(){ echo \"$(echo inner; echo second)\"; }",
    "body": "() {  echo \"$(echo inner; echo second)\"\n}",
    "status": 0
  }
];

for (const fixture of fixtures) test('exported function environment preserves recorded Bash body: ' + fixture.source, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'inspect', execute: context => {
    calls++; assert.equal(context.env['BASH_FUNC_f%%'], fixture.body); return { exitCode: 0 };
  } }]);
  const source = fixture.source + '\nexport -f f; inspect';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    assert.equal(execution.files.size, 0); assert.equal(execution.result.stdout.length, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
