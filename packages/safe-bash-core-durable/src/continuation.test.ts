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
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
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
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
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
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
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
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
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
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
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

test("continued list and case operators preserve selected branches across every restore", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = ': &\\\n& record and; ((0)) |\\\n| record or; case a in a) record a;\\\n& b) record fall;\\\n;\\\n& a) record retest;\\\n; esac';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let index = 0; index < 90; index++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [['and'], ['or'], ['a'], ['fall'], ['retest']]);
  } finally { await fs.destroy(); }
});

test("continued expansion tokens run substitutions once and retain parameter and arithmetic meaning", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(context.args[0] ?? 'hi')); return { exitCode: 0 }; } },
  ]);
  const c = (text: string): string => [...text].join('\\\n');
  const source = `name=abcd; set -- 1 2 3 4 5 6 7 8 9 ten;
    record "${c('$(')}emit one)" "${c('$((')}1+2${c('))')}" "${c('$' + '{name}')}" "${c('$name')}" "${c('$#')}" "${c('$$')}" "${c('$' + '{10}')}" "${c('$' + '{#name}')}" "${c('$' + '{#?}')}" "${c('$' + '{##}')}";
    record "${c('$' + '{missing:-')}$(emit fallback)}" "${c('$' + '{name##')}a*}";
    ${c('((')}1${c('))')}; record "$?";
    for ${c('((')}i=0;i<1;i++${c('))')}; do record "$i"; done`;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let index = 0; index < 180; index++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && source.startsWith('emit', event.offset)) assert.ok([source.indexOf('emit one'), source.indexOf('emit fallback')].includes(event.offset));
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 2);
    assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, [['one', '3', 'abcd', 'abcd', '10', '2', 'ten', '4', '1', '2'], ['fallback', ''], ['0'], ['0']]);
  } finally { await fs.destroy(); }
});

test("continued redirection operators and descriptor numbers retain file ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(context.args[0]!)); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { effects++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = "emit first 1\\\n2>/out >\\\n&1\\\n2; emit second >\\\n>/out; copy 3<\\\n&0 <\\\n<\\\n-'END'\n\tliteral\\\n\tvalue\nEND\n";
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let index = 0; index < 100; index++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 3);
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'firstsecond');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'literal\\\nvalue\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("continued unsupported operators reject before effects and quoted tokens stay literal", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    for (const suffix of ['record <\\\n|/out', 'record |\\\n& & record', 'record ${missing:-<\\\n(record}']) {
      assert.throws(() => new DurableExecution('record before; ' + suffix, { commands, fs }), SyntaxError, suffix);
    }
    const source = "record '$\\\n(record)' '&\\\n&'; # comment\\\nrecord visible";
    const result = await new DurableExecution(source, { commands, fs }).run();
    assert.equal(result.exitCode, 0);
    assert.deepEqual(rows, [['$\\\n(record)', '&\\\n&'], ['visible']]);
  } finally { await fs.destroy(); }
});

test("continued substitution-shaped document delimiters remain literal and never execute", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0, copies = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: () => { effects++; return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { copies++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = "copy <<$\\\n(emit)\none\n$(emit)\ncopy <<$\\\n{missing}\ntwo\n${missing}\ncopy <<$(em\\\nit)\nthree\n$(emit)\ncopy <<$(emit 'quoted')\nfour\n$(emit 'quoted')\n";
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let index = 0; index < 100; index++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(effects, 0);
    assert.equal(copies, 4);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'one\ntwo\nthree\nfour\n');
  } finally { await fs.destroy(); }
});

test("snapshots from the old continuation grammar reject before execution", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = '(\\\n(1))';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    const state = JSON.parse(execution.snapshot());
    state.version = 28;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /Invalid durable shell snapshot/);
    const restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal((await restored.run()).exitCode, 0);
    assert.equal(restored.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
