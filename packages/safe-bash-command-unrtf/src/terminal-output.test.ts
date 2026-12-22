import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/fs/memory';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { FsError } from 'safe-bash-contracts/errors';
import { createUnrtfCommand, unrtf, type UnrtfCommandOptions } from './index.js';

const rich = String.raw`{\b Revenue} increased {\i steadily}. \ul Forecast\ulnone remains strong.\par `;
const paragraph = '<p><strong>Revenue</strong> increased <em>steadily</em>. <u>Forecast</u>remains strong.</p>';
async function fixture(input = '{\\rtf1 ' + rich.repeat(400) + '}') {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input', new TextEncoder().encode(input));
  const chunks: Uint8Array[] = [], errors: Uint8Array[] = [];
  const controller = new AbortController(), cleanups: (() => void | Promise<void>)[] = [];
  const budget = {hasInfiniteFsOps:true, limits:{maxOutputBytes:Infinity}, bytes:0};
  const exhausted = new Error('output limit');
  const stdout = {
    budget,
    takeUtf8Output() { return Buffer.concat(chunks).toString(); },
    async write(bytes: Uint8Array) {
      if (bytes.length > budget.limits.maxOutputBytes - budget.bytes) throw exhausted;
      budget.bytes += bytes.length;
      chunks.push(bytes.slice());
    },
  };
  const carrier = createCommandArguments(['--html', '/input']);
  const context = {command:'unrtf', args:carrier.args, argumentValues:carrier, cwd:'/', env:{}, fs,
    signal:controller.signal, stdout, stderr:{async write(bytes:Uint8Array) { errors.push(bytes.slice()); }},
    stdin:(async function* () { yield new TextEncoder().encode(input); })(),
    registerCleanup(cleanup:() => void | Promise<void>) { cleanups.push(cleanup); },
  } as CommandContext;
  return {fs, chunks, errors, controller, budget, stdout, context, exhausted,
    async close() { await Promise.all(cleanups.map(cleanup => cleanup())); await fs.destroy(); },
  };
}

test('strict HTML literal files batch terminal capture with CLI/SDK parity', async () => {
  for (const cli of [true, false]) {
    const f = await fixture();
    try {
      const result = cli ? await createUnrtfCommand().execute(f.context) : await unrtf(f.context, {file:'/input'});
      assert.equal(result.exitCode, 0);
      assert.equal(f.stdout.takeUtf8Output(), '<!DOCTYPE html><html><body>' + paragraph.repeat(400) + '</body></html>');
      assert.deepEqual(f.chunks.map(bytes => bytes.length), [16384, 16384, 3673]);
    } finally { await f.close(); }
  }
});

test('stdin, GNU, text, files, pipes, unknown sinks and finite memory/fs limits keep fragment writes', async () => {
  for (const mode of ['stdin', 'dash', 'gnu', 'text', 'file', 'pipe', 'unknown', 'fs', 'memory', 'retained', 'old-capture']) {
    const f = await fixture();
    const options:UnrtfCommandOptions = {file:'/input'};
    if (mode === 'stdin') delete options.file;
    if (mode === 'dash') options.file = '-';
    if (mode === 'gnu') options.profile = 'gnu-0.21.10';
    if (mode === 'text') options.format = 'text';
    if (mode === 'file') Object.assign(f.context, {stdoutFile:{path:'/out'}});
    if (mode === 'pipe') Object.assign(f.stdout, {isPipeStage:true});
    if (mode === 'unknown') Object.assign(f.stdout, {takeUtf8Output:undefined});
    if (mode === 'old-capture') Object.assign(f.stdout, {budget:undefined});
    if (mode === 'fs') f.budget.hasInfiniteFsOps = false;
    if (mode === 'memory') Object.assign(f.context, {memoryBudget:{reserve() { return () => {}; }}});
    if (mode === 'retained') options.limits = {retainedBytes:10_000_000};
    try {
      assert.equal((await unrtf(f.context, options)).exitCode, 0, mode);
      assert.ok(f.chunks.length > 3, mode);
    } finally { await f.close(); }
  }
});

test('terminal output limits preserve fragment admission at buffer boundaries', async () => {
  for (const maximum of [24, 25, 16383, 16384, 16385, 32767, 32768, 32769]) {
    const outcomes = [];
    for (const capture of [false, true]) {
      const f = await fixture();
      f.budget.limits.maxOutputBytes = maximum;
      if (!capture) Object.assign(f.stdout, {takeUtf8Output:undefined});
      try {
        await assert.rejects(unrtf(f.context, {file:'/input'}), error => error === f.exhausted);
        outcomes.push(Buffer.concat(f.chunks));
        assert.equal(f.budget.bytes, outcomes.at(-1)!.length);
      } finally { await f.close(); }
    }
    assert.deepEqual(outcomes[1], outcomes[0], String(maximum));
  }
});

test('malformed input and renderer quotas retain exactly the streamed partial output', async () => {
  for (const ending of ['', String.raw`\cf99}`, String.raw`\trowd}`]) {
    for (const limits of [{}, {outputBytes:20000}, {work:10000}, {tokens:2000}]) {
      const outcomes = [];
      for (const capture of [false, true]) {
        const f = await fixture('{\\rtf1 ' + rich.repeat(300) + ending);
        if (!capture) Object.assign(f.stdout, {takeUtf8Output:undefined});
        try {
          const result = await unrtf(f.context, {file:'/input', limits});
          outcomes.push([result, Buffer.concat(f.chunks), Buffer.concat(f.errors)]);
        } finally { await f.close(); }
      }
      assert.deepEqual(outcomes[1], outcomes[0]);
    }
  }
});

test('failed terminal writes are never retried and keep their original reason', async () => {
  for (const count of [1, 400]) {
    const f = await fixture('{\\rtf1 ' + rich.repeat(count) + '}');
    const reason = new Error('sink failed');
    let attempts = 0;
    f.stdout.write = async () => { attempts++; throw reason; };
    try {
      await assert.rejects(unrtf(f.context, {file:'/input'}), error => error === reason);
      assert.equal(attempts, 1);
      assert.equal(f.errors.length, 0);
    } finally { await f.close(); }
  }
});

test('abort discards pending terminal bytes without a late flush', async () => {
  const f = await fixture();
  const reason = new Error('cancelled');
  const write = f.stdout.write.bind(f.stdout);
  f.stdout.write = async bytes => { await write(bytes); f.controller.abort(reason); };
  try {
    await assert.rejects(unrtf(f.context, {file:'/input'}));
    assert.equal(f.chunks.length, 1);
    assert.equal(f.chunks[0]!.length, 16384);
    assert.equal(f.errors.length, 0);
  } finally { await f.close(); }
});

test('pipe closure keeps immediate fragment delivery', async () => {
  const f = await fixture();
  Object.assign(f.stdout, {isPipeStage:true});
  let attempts = 0;
  f.stdout.write = async () => { attempts++; throw new FsError('EPIPE'); };
  try {
    assert.equal((await unrtf(f.context, {file:'/input'})).exitCode, 1);
    assert.equal(attempts, 1);
    assert.match(Buffer.concat(f.errors).toString(), /EPIPE/);
  } finally { await f.close(); }
});

test('pending HTML is visible before picture creation and survives picture failure', async () => {
  for (const exists of [false, true]) {
    const f = await fixture(String.raw`{\rtf1 Before{\pict\pngblip 8950}After}`);
    if (exists) await writeFuseFile(f.fs, '/pict001.png', Uint8Array.of(1));
    let observed = false;
    const lookup = f.fs.lookup.bind(f.fs);
    f.fs.lookup = async (...args) => {
      if (new TextDecoder().decode(args[1]) === 'pict001.png') {
        observed = true;
        assert.ok(f.stdout.takeUtf8Output().includes('Before'));
      }
      return lookup(...args);
    };
    try {
      assert.equal((await unrtf(f.context, {file:'/input'})).exitCode, exists ? 1 : 0);
      assert.equal(observed, true);
      assert.deepEqual(await readFuseFile(f.fs, '/pict001.png'), exists ? Uint8Array.of(1) : Uint8Array.of(137,80));
    } finally { await f.close(); }
  }
});
