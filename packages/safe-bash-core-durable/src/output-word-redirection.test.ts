import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceFuseFileSystem, createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, renameFusePath, statFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {"source": "both >&file; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "files": {"file": "outerr"}, "errors": false},
  {"source": "both 1>&file; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "files": {"file": "outerr"}, "errors": false},
  {"source": "both 2>&file; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "", "files": {"file": "old"}, "errors": true},
  {"source": "n=file; both >&\"$n\"; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "files": {"file": "outerr"}, "errors": false},
  {"source": "n=3; { both >&\"$n\"; } 3>file; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "err", "files": {"file": "out"}, "errors": false},
  {"source": "both >&\"3-\"; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "files": {"file": "old", "3-": "outerr"}, "errors": false},
  {"source": "both >&file-; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "", "files": {"file": "old"}, "errors": true},
  {"source": "set -C; both >&file; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "", "files": {"file": "old"}, "errors": true},
  {"source": "set -C; both >&fresh; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "files": {"file": "old", "fresh": "outerr"}, "errors": false},
  {"source": "both >&+3; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "files": {"file": "old", "+3": "outerr"}, "errors": false},
  {"source": "both >&999999999999999999999999; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "", "files": {"file": "old"}, "errors": true},
  {"source": "n=; both >&\"$n\"; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "", "files": {"file": "old"}, "errors": true},
  {"source": "n=; both >&$n; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "", "files": {"file": "old"}, "errors": true},
  {"source": "both >&/dev/null; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "files": {"file": "old"}, "errors": false},
  {"source": "both >&missing/path; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "", "files": {"file": "old"}, "errors": true},
  {"source": "both >&directory; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "", "files": {"file": "old"}, "errors": true},
  {"source": "f(){ both; } >&file; f; f; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "files": {"file": "outerr"}, "errors": false}
];
for (const fixture of fixtures) test('output-word redirection restores recorded Bash behavior: ' + fixture.source, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  await writeFuseFile(fs, '/file', new TextEncoder().encode('old')); await mkdirFusePath(fs, '/directory');
  const commands = new CommandRegistry([
    { name: 'both', execute: async context => {
      await context.stdout.write(new TextEncoder().encode('out')); await context.stderr.write(new TextEncoder().encode('err')); return { exitCode: 0 };
    } },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.map(arg => '<' + arg + '>').join(''))); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    if (fixture.errors) assert.ok(execution.result.stderr.length);
    else assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    for (const path of ['file', 'fresh', '3-', '+3']) {
      if (Object.hasOwn(fixture.files, path)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/' + path)), (fixture.files as Record<string, string>)[path]);
      else await assert.rejects(statFusePath(fs, '/' + path), { code: 'ENOENT' });
    }
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('output-word redirection pauses with both streams bound to one retained file', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let selected = 0, effects = 0;
  const commands = new CommandRegistry([
    { name: 'choose', execute: async context => { selected++; await context.stdout.write(new TextEncoder().encode('file')); return { exitCode: 0 }; } },
    { name: 'both', execute: async context => {
      effects++; await Promise.all([context.stdout.write(new Uint8Array([111])), context.stderr.write(new Uint8Array([101]))]); return { exitCode: 0 };
    } },
  ]);
  const source = 'both >&$(choose)', execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (event.kind === 'after-redirection') { reached.resolve(); return 'pause'; } } });
  try {
    await reached.promise; await execution.pause(); assert.equal(selected, 1); assert.equal(effects, 0);
    const checkpoint = execution.snapshot(), state = JSON.parse(checkpoint) as { fds: Record<string, string> };
    assert.equal(state.fds['1'], state.fds['2']); assert.equal(execution.files.size, 1);
    await renameFusePath(fs, '/file', '/moved'); await writeFuseFile(fs, '/file', new TextEncoder().encode('replacement'));
    const resumed = DurableExecution.restore(source, checkpoint, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    const stopped = new Error('old host stopped'); controller.abort(stopped); await assert.rejects(running, error => error === stopped);
    assert.equal((await resumed.run()).exitCode, 0); assert.equal(selected, 1); assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'oe');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'replacement'); assert.equal(resumed.files.size, 0);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('output-word redirection releases displaced pipeline endpoints before host invocation', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0, copies = 0;
  const commands = new CommandRegistry([
    { name: 'both', execute: async context => {
      effects++; await context.stdout.write(new Uint8Array([111])); await context.stderr.write(new Uint8Array([101])); return { exitCode: 0 };
    } },
    { name: 'copy', execute: async context => { copies++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  try {
    for (const source of ['both >&file | copy', 'both >&file |& copy']) {
      let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(execution.result.stdout.length, 0); assert.equal(execution.result.stderr.length, 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'oe'); assert.equal(execution.files.size, 0);
    }
    assert.equal(effects, 2); assert.equal(copies, 2);
  } finally { await fs.destroy(); }
});

test('byte source output-word filenames retain exact bytes and binary stream output', async () => {
  const fs = createMemoryFuseFileSystem(), name = new TextEncoder().encode('raw');
  const lookup = fs.lookup.bind(fs), create = fs.create!.bind(fs); let creates = 0;
  fs.lookup = (parent, bytes, options) => lookup(parent, bytes.length === 1 && bytes[0] === 255 ? name : bytes, options);
  fs.create = (parent, bytes, options) => {
    assert.deepEqual([...bytes], [255]); creates++; return create(parent, name, options);
  };
  const commands = new CommandRegistry([{ name: 'both', execute: async context => {
    await context.stdout.write(new Uint8Array([0, 254])); await context.stderr.write(new Uint8Array([255])); return { exitCode: 0 };
  } }]);
  const source = new Uint8Array([...new TextEncoder().encode('both >&"'), 255, 34]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(creates, 1);
    assert.deepEqual([...await readFuseFile(fs, '/raw')], [0, 254, 255]); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
