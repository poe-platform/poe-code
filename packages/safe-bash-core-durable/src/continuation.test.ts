import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";

test("continued compound keywords restore every boundary with original command offsets", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const offsets: number[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const k = (word: string): string => [...word].join('\\\n');
  const source = `${k('function')} f { record fn; };
    ${k('if')} ((0)); ${k('then')} record wrong; ${k('elif')} :; ${k('then')} f; ${k('else')} record wrong; ${k('fi')};
    ${k('if')} ((0)); ${k('then')} record wrong; ${k('else')} record else; ${k('fi')};
    ${k('for')} item ${k('in')} a b; ${k('do')} record "$item"; ${k('done')};
    set -- pos; ${k('for')} item; ${k('do')} record positional "$item"; ${k('done')};
    ${k('for')} ((i=0;i<1;i++)); ${k('do')} record arithmetic; ${k('done')};
    ${k('while')} ((w++<1)); ${k('do')} record while; ${k('done')};
    ${k('until')} ((u++>0)); ${k('do')} record until; ${k('done')};
    ${k('case')} word ${k('in')} word) record case;; ${k('esac')}`;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let index = 0; index < 300; index++) {
      const event = await execution.step();
      assert.equal(event.source, source);
      if (event.kind === 'before-command' && source.startsWith('record', event.offset)) offsets.push(event.offset);
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [['fn'], ['else'], ['a'], ['b'], ['positional', 'pos'], ['arithmetic'], ['while'], ['until'], ['case']]);
    assert.deepEqual(offsets, ['record fn', 'record else', 'record "$item"', 'record "$item"', 'record positional', 'record arithmetic', 'record while', 'record until', 'record case'].map(text => source.indexOf(text)));
  } finally { await fs.destroy(); }
});

test("continued keyword prefixes and quoted words remain ordinary command names", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry(['ifx', 'donez', 'functionf', 'if', 'if:', 'fix'].map(name => ({ name, execute: () => { calls.push(name); return { exitCode: 0 }; } })));
  const source = 'i\\\nfx; done\\\nz; fun\\\nctionf; "i\\\nf"; i\\f; if\\\n:; if :; then fi\\\nx; fi';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let index = 0; index < 80; index++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(calls, ['ifx', 'donez', 'functionf', 'if', 'if', 'if:', 'fix']);
  } finally { await fs.destroy(); }
});

test("keyword continuation does not rewrite quoted document bodies or checkpoint source", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    effects++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = "i\\\nf :; th\\\nen copy <<'END'\nfi\\\nthen\nEND\nf\\\ni";
  try {
    let execution = new DurableExecution(source, { commands, fs });
    const checkpoint = execution.snapshot();
    assert.throws(() => DurableExecution.restore(source.split('\\\n').join(''), checkpoint, { commands, fs }), /source does not match/);
    for (let index = 0; index < 60; index++) {
      const event = await execution.step();
      assert.equal(event.source, source);
      if (event.kind === 'before-command' && source.startsWith('copy', event.offset)) assert.equal(event.offset, source.indexOf('copy'));
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'fi\\\nthen\n');
  } finally { await fs.destroy(); }
});

test("continued braces and negation retain compound boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = '!\\\n :; record "$?"; {\\\n record group; }; function f {\\\n record function; }; f; for ((i=0;i<1;i++)); {\\\n record arithmetic; }; !( : ); record "$?"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let index = 0; index < 140; index++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [['1'], ['group'], ['function'], ['arithmetic'], ['1']]);
  } finally { await fs.destroy(); }
});

test("continued keywords survive saved source, eval, signals and retained redirections", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: async context => {
    rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 };
  } }]);
  const body = 'fo\\\nr item i\\\nn a b; d\\\no record "$item"; do\\\nne; eval \'i\\\nf :; th\\\nen record dynamic; f\\\ni\'';
  const source = 'trap "record signal" USR1; source /program >/output';
  let mutated = false, signalled = false;
  await writeFuseFile(fs, '/program', new TextEncoder().encode(body));
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let index = 0; index < 120; index++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') { await writeFuseFile(fs, '/program', new TextEncoder().encode('exit 77')); mutated = true; }
      if (event.kind === 'loop-iteration' && !signalled) { execution.deliverSignal('USR1'); signalled = true; }
      if (event.kind === 'before-command' && event.source === body && body.startsWith('record', event.offset)) assert.equal(event.offset, body.indexOf('record'));
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.ok(mutated && signalled);
    assert.equal(execution.result.exitCode, 0);
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(execution.result.stdout.length, 0);
    assert.deepEqual(rows, [['signal'], ['a'], ['b'], ['dynamic']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/output')), 'signal\na\nb\ndynamic\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
