import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectBytes, createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath } from '@poe-code/safe-fs/runtime-core';
import type { CommandInvoker } from 'safe-bash-contracts/command';
import { createNodeCommand } from './commands/node/index.js';
import type { NodeLimits } from './index.js';

async function run(source: string, invoke: CommandInvoker, limits?: Partial<NodeLimits>) {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await mkdirFusePath(fs, '/work/sub', { recursive: true });
  try {
    const result = await createNodeCommand(limits ? { limits } : {}).execute({
      command: 'node', args: ['-e', source], fs, cwd: '/work', env: { ORIGINAL: 'yes' }, invoke,
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

test('child commands receive binary input, relative cwd and a replacement environment', async () => {
  let calls = 0;
  const result = await run(`
    const cp = require('child_process');
    process.env.CHANGED = 'guest'; delete process.env.ORIGINAL;
    console.log(cp.execFileSync('tool', ['a; echo unsafe'], {input:Buffer.from([0,255,128]),cwd:'sub',env:{ONLY:42,OMIT:undefined},encoding:'utf8'}));
    cp.execFileSync('tool', {input:'café'});
  `, async (name, args, options) => {
    assert.equal(name, 'tool');
    assert.equal(options?.replaceEnv, true);
    assert.equal(options.externalInvocation, true);
    assert.ok(options.signal);
    if (++calls === 1) {
      assert.deepEqual(args, ['a; echo unsafe']);
      assert.equal(options.cwd, '/work/sub');
      assert.deepEqual(options.env, { ONLY: '42' });
      assert.deepEqual(await collectBytes(options.stdin!, { maxBytes: 100 }), Uint8Array.of(0, 255, 128));
      await options.stdout!.write(new TextEncoder().encode('ok'));
    } else {
      assert.deepEqual(args, []);
      assert.equal(options.cwd, '/work');
      assert.deepEqual(options.env, { CHANGED: 'guest' });
      assert.deepEqual(await collectBytes(options.stdin!, { maxBytes: 100 }), new TextEncoder().encode('café'));
    }
    return { exitCode: 0 };
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ok\n');
  assert.equal(calls, 2);
});

test('failed children retain both encoded output streams and inherit stderr', async () => {
  const result = await run(`
    const cp = require('child_process');
    for (const encoding of ['hex','buffer']) {
      try { cp.execSync('false', {encoding}); } catch(e) {
        console.log(e.status, e.signal, e.stdout.toString('hex'), e.stderr.toString('hex'), e.output[0], e.output[1] === e.stdout, e.output[2] === e.stderr);
      }
    }
  `, async (_name, _args, options) => {
    await options!.stdout!.write(Uint8Array.of(0, 255));
    await options!.stderr!.write(new TextEncoder().encode('err'));
    return { exitCode: 7 };
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '7 null 00ff 657272 null true true\n'.repeat(2));
  assert.equal(result.stderr, '657272err');
});

for (const method of ['execSync', 'execFileSync']) {
  for (const encoding of ['buffer', 'utf8', 'hex', 'base64', 'latin1'] as const) {
    for (const status of [0, 7]) test(`${method} forwards ${encoding} stderr after exit ${status}`, async () => {
      const payload = Buffer.from('café\n');
      const encoded = encoding === 'buffer' ? payload : payload.toString(encoding);
      const result = await run(`
        const cp = require('child_process');
        const describe = value => Buffer.isBuffer(value) ? value.toString('hex') : value;
        try {
          console.log(JSON.stringify([describe(cp.${method}('tool', {encoding:'${encoding}'}))]));
        } catch (error) {
          console.log(JSON.stringify([error.status, describe(error.stdout), describe(error.stderr),
            error.output[1] === error.stdout, error.output[2] === error.stderr]));
        }
      `, async (_name, _args, options) => {
        // Reuse borrowed storage and split the UTF-8 character across child writes.
        const chunk = new Uint8Array(1);
        for (const byte of payload) {
          chunk[0] = byte;
          await options!.stdout!.write(chunk);
          await options!.stderr!.write(chunk);
        }
        chunk[0] = 0;
        return { exitCode: status };
      });
      const captured = Buffer.isBuffer(encoded) ? encoded.toString('hex') : encoded;
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, JSON.stringify(status === 0 ? [captured] : [status, captured, captured, true, true]) + '\n');
      assert.equal(result.stderr, Buffer.isBuffer(encoded) ? encoded.toString() : encoded);
    });
  }
}

test('encoded child stderr counts its expanded bytes against the parent output limit', async () => {
  for (const outputBytes of [7, 8]) {
    const result = await run(`try { require('child_process').execSync('tool', {encoding:'hex'}); } catch {}`,
      async (_name, _args, options) => {
        await options!.stderr!.write(Buffer.from('note'));
        return { exitCode: 0 };
      }, { outputBytes });
    assert.equal(result.exitCode, outputBytes === 8 ? 0 : 1);
    assert.equal(result.stdout, '');
    if (outputBytes === 8) assert.equal(result.stderr, '6e6f7465');
    else assert.notEqual(result.stderr, '6e6f7465');
  }
});

for (const launchFailure of [true, false]) test(`execFileSync distinguishes launch failure ${launchFailure} from exit 127`, async () => {
  const result = await run(`
    try { require('child_process').execFileSync('tool'); }
    catch (error) {
      console.log(JSON.stringify([error.code, error.status, error.signal, error.stdout.length, error.stderr.length]));
    }
  `, async (_name, _args, options) => {
    if (launchFailure) await options!.onLaunchFailure!('No such file or directory');
    return {exitCode: 127, launchFailure};
  });
  assert.deepEqual(result, {
    exitCode: 0, stderr: '',
    stdout: JSON.stringify([launchFailure ? 'ENOENT' : null, launchFailure ? null : 127, null, 0, 0]) + '\n',
  });
});

test('invalid child options fail before dispatch', async () => {
  const result = await run(`
    const cp=require('child_process');
    for (const options of [{cwd:'/missing'}, {env:'no'}, {input:123}, {timeout:1}, {env:{BAD:'a\u0000b'}}]) {
      try { cp.execFileSync('tool', [], options); console.log('accepted'); } catch(e) { console.log('rejected'); }
    }
  `, async () => { assert.fail('invalid options dispatched'); });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'rejected\n'.repeat(5));
});

test('child input respects byte view offsets and explicit string encodings', async () => {
  const inputs: Uint8Array[] = [];
  const result = await run(`
    const cp=require('child_process');
    const bytes=Uint8Array.from([99,0,255,99]);
    cp.execFileSync('tool', {input:new DataView(bytes.buffer,1,2)});
    cp.execFileSync('tool', {input:'00ff',encoding:'hex'});
    cp.execFileSync('tool');
  `, async (_name, _args, options) => {
    inputs.push(await collectBytes(options!.stdin!, { maxBytes: 100 }));
    return { exitCode: 0 };
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inputs, [Uint8Array.of(0, 255), Uint8Array.of(0, 255), new Uint8Array()]);
});

test('child dispatch observes caller cancellation and preserves its reason', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error('stop child');
  try {
    await assert.rejects(async () => createNodeCommand().execute({
      command: 'node', args: ['-e', `try {require('child_process').execSync('tool');}catch {}`],
      fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource(''),
      stdout: { async write() { assert.fail('unexpected output'); } },
      stderr: { async write() { assert.fail('caller cancellation is not a diagnostic'); } },
      async invoke(_name, _args, options) {
        controller.abort(reason);
        assert.equal(options!.signal!.reason, reason);
        options!.signal!.throwIfAborted();
        return { exitCode: 0 };
      },
    }), (error: unknown) => error === reason);
  } finally { await fs.destroy(); }
});

test('caught child input and aggregate output limit violations remain fatal', async () => {
  let called = 0;
  const input = await run(`try {require('child_process').execSync('cat',{input:new Uint8Array(9)});} catch {}`, async () => {
    called++; return { exitCode: 0 };
  }, { fileBytes: 8 });
  assert.equal(input.exitCode, 1);
  assert.equal(called, 0);
  assert.match(input.stderr, /child input limit exceeded/);
  const output = await run(`try {for(let i=0;i<3;i++)require('child_process').execSync('tool');}catch {}`, async (_name, _args, options) => {
    await options!.stdout!.write(new Uint8Array(32));
    return { exitCode: 0 };
  }, { outputBytes: 64 });
  assert.equal(output.exitCode, 1);
  assert.match(output.stderr, /child output limit exceeded/);
});
