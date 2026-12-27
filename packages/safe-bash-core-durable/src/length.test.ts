import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";

test("parameter lengths count Unicode characters and preserve positional length and count distinctions", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'fail', execute: () => ({ exitCode: 123 }) },
  ]);
  const source = 'x=🙂é; record "${#x}" "${#missing}"; set -- abc "" c d e f g h i tenth; fail; record "${#@}" "${#*}" "${#1}" "${#2}" "${#10}" "${##}" "${#?}" "${#}" "${#:-fallback}"; record "${#?fallback}" "${#-fallback}" "${#+fallback}" "${#=fallback}" "${#:?}"; set --; record "${#@}" "${#*}"; __proto__=safe; record "${#__proto__}" "${#constructor}"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['2', '0'], ['10', '10', '3', '0', '5', '2', '3', '10', '10'], ['10', '10', 'fallback', '10', '10'], ['0', '0'], ['4', '0']]);
  } finally { await fs.destroy(); }
});

test("length output uses normal splitting and scalar expansion in assignments, loops, patterns and documents", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'x=abcdef; IFS=6; record ${#x} "${#x}"; n=${#x}; record "$n"; IFS=; for item in ${#x}; do record "$item"; done; case ${#x} in ${#x}) record chosen;; esac; copy >"/${#x}" <<END\n${#x}\nEND';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['', '6'], ['6'], ['6'], ['chosen']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/6')), '6\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("nounset lengths checkpoint missing names while safe positional vectors and lazy alternatives remain valid", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    for (const body of ['record "${#missing}"', 'for x in ${#missing}; do :; done', 'case x in ${#missing}) :;; esac', 'record "${#1}"']) {
      rows.length = 0;
      const source = 'set -u; x=; record "${#x}" "${#@}" "${#*}" "${##}" "${x+${#x}}" "${missing+${#missing}}"; trap \'record "$?"\' EXIT; ' + body + '; record wrong';
      let execution = new DurableExecution(source, { commands, fs });
      let errors = 0;
      for (let count = 0; count < 140; count++) {
        const event = await execution.step();
        if (event.kind === 'before-unbound-variable') errors++;
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', body);
      assert.equal(execution.result.exitCode, 127, body);
      assert.equal(errors, 1, body);
      assert.deepEqual(rows, [['0', '0', '0', '1', '0', ''], ['127']], body);
      assert.equal(new TextDecoder().decode(execution.result.stderr), (body.includes('#1') ? '1' : 'missing') + ': unbound variable\n');
    }
  } finally { await fs.destroy(); }
});

test("length values already expanded before a substitution remain fixed through signals and restores", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(':')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=old; trap "x=longer" USR1; record "${#x}$(emit)${#x}"; x=a y=${#x}; record "$y"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'substitution-enter') execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 1);
    assert.deepEqual(rows, [['3:6'], ['1']]);
  } finally { await fs.destroy(); }
});

test("unclosed length syntax rejects before effects and restoration retains output quotas", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } }]);
  try {
    for (const expression of ['${#x']) {
      assert.throws(() => new DurableExecution('effect; : ' + expression, { commands, fs }), SyntaxError, expression);
    }
    assert.equal(effects, 0);
    const source = 'x=long; effect "${#x}"; effect "${#x}"';
    let execution = new DurableExecution(source, { commands, fs, limits: { maxOutputBytes: 1 } });
    await assert.rejects(async () => {
      for (let count = 0; count < 40; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxOutputBytes: 100 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /output.*limit/i);
    assert.equal(effects, 2);
  } finally { await fs.destroy(); }
});
