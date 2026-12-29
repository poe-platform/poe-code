import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectBytes, createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import type { CommandInvoker } from 'safe-bash-contracts/command';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, invoke: CommandInvoker, options: NodeCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem(); let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {}, invoke,
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('spawn streams virtual stdin and output while guest timers remain runnable', async () => {
  const result = await run(`
    const child = require('node:child_process').spawn('tool', ['literal;arg'], {env:{ONLY:'yes'}});
    const events = [];
    child.on('spawn', () => events.push('spawn'));
    child.stdout.setEncoding('utf8').on('data', value => events.push('out:' + value));
    child.stderr.on('data', value => events.push('err:' + value));
    child.on('exit', code => events.push('exit:' + code));
    child.on('close', code => console.log(events.join(','), 'close:' + code));
    setImmediate(() => { events.push('timer'); child.stdin.end('input'); });
    console.log('entry');
  `, async (name, args, options) => {
    options!.onLaunch?.();
    assert.equal(name, 'tool'); assert.deepEqual(args, ['literal;arg']);
    assert.deepEqual(options!.env, {ONLY:'yes'});
    assert.equal(options!.externalInvocation, true);
    assert.equal(new TextDecoder().decode(await collectBytes(options!.stdin!, {maxBytes:100})), 'input');
    await options!.stdout!.write(new TextEncoder().encode('ok'));
    await options!.stderr!.write(new TextEncoder().encode('warn'));
    return {exitCode:3};
  });
  assert.deepEqual(result, {exitCode:0, stdout:'entry\nspawn,timer,out:ok,err:warn,exit:3 close:3\n', stderr:''});
});

test('exec and execFile callbacks capture output, report status, and preserve shell dispatch', async () => {
  const calls: string[] = [];
  const result = await run(`
    const cp = require('child_process');
    cp.exec('echo ok', (error, stdout, stderr) => {
      console.log(error, typeof stdout, stdout, stderr);
      cp.execFile('tool', ['arg'], {encoding:'buffer'}, (error, stdout, stderr) => {
        console.log(error.code, error.signal, Buffer.isBuffer(stdout), stdout.toString(), stderr.toString());
      });
    });
    console.log('entry');
  `, async (name, args, options) => {
    options!.onLaunch?.();
    calls.push(name);
    assert.deepEqual(args, name === 'sh' ? ['-c','echo ok'] : ['arg']);
    await options!.stdout!.write(new TextEncoder().encode('out'));
    await options!.stderr!.write(new TextEncoder().encode('err'));
    return {exitCode:name === 'sh' ? 0 : 7};
  });
  assert.deepEqual(result, {exitCode:0, stdout:'entry\nnull string out err\n7 null true out err\n', stderr:''});
  assert.deepEqual(calls, ['sh','tool']);
});

test('spawn failures emit error then close without an exit event', async () => {
  const result = await run(`
    const child = require('child_process').spawn('missing');
    child.on('spawn', () => console.log('unexpected spawn'));
    child.on('error', error => console.log('error', error.code));
    child.on('exit', () => console.log('unexpected exit'));
    child.on('close', () => console.log('close'));
    console.log('entry');
  `, async () => { throw Object.assign(new Error('missing'), {code:'ENOENT'}); });
  assert.deepEqual(result, {exitCode:0, stdout:'entry\nerror ENOENT\nclose\n', stderr:''});
});

test('returned launch failures emit ENOENT and empty streams without spawn or exit', async () => {
  const result = await run(`
    const cp = require('child_process');
    const child = cp.execFile('missing', (error, out, err) => console.log(error.code, JSON.stringify([out, err])));
    child.on('spawn', () => console.log('unexpected spawn'));
    child.on('exit', () => console.log('unexpected exit'));
    child.on('close', (code, signal) => console.log(code, signal));
  `, async (_name, _args, options) => {
    await options!.onLaunchFailure!('No such file or directory');
    return {exitCode:127, launchFailure:true};
  });
  assert.deepEqual(result, {exitCode:0, stdout:'ENOENT ["",""]\n-2 null\n', stderr:''});
});

test('kill cancels the virtual invocation and retires it before close', async () => {
  let aborted = false;
  const result = await run(`
    const child = require('child_process').spawn('wait');
    child.on('spawn', () => console.log(child.kill(), child.killed));
    child.on('close', (code, signal) => console.log(code, signal));
  `, async (_name, _args, options) => {
    options!.onLaunch?.();
    await new Promise<void>(resolve => {
      const abort = () => { aborted = true; resolve(); };
      options!.signal!.addEventListener('abort', abort, {once:true});
      if (options!.signal!.aborted) abort();
    });
    options!.signal!.throwIfAborted();
    return {exitCode:0};
  });
  assert.equal(aborted, true);
  assert.deepEqual(result, {exitCode:0, stdout:'true true\nnull SIGTERM\n', stderr:''});
});

test('child timeouts and maxBuffer are catchable while invocation budgets remain fatal', async () => {
  const result = await run(`
    require('child_process').execFile('tool', {maxBuffer:2}, error => console.log(error.code));
  `, async (_name, _args, options) => {
    options!.onLaunch?.();
    await options!.stdout!.write(new TextEncoder().encode('large'));
    return {exitCode:0};
  });
  assert.deepEqual(result, {exitCode:0, stdout:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER\n', stderr:''});
  const limited = await run(`require('child_process').execFile('tool', () => {});`, async (_name, _args, options) => {
    options!.onLaunch?.();
    await options!.stdout!.write(new Uint8Array(101)); return {exitCode:0};
  }, {limits:{outputBytes:100}});
  assert.equal(limited.exitCode,1);
  assert.match(limited.stderr,/child output limit exceeded/);
});

test('timeouts cancel children without failing the parent and stdio stays virtual', async () => {
  let aborted = false;
  const result = await run(`
    const cp = require('child_process');
    cp.execFile('wait', {timeout:1}, error => console.log(error.code, error.signal));
    cp.spawn('tool', [], {stdio:['ignore','inherit','ignore']});
  `, async (name, _args, options) => {
    options!.onLaunch?.();
    if (name === 'tool') {
      await options!.stdout!.write(new TextEncoder().encode('inherited\n'));
      await options!.stderr!.write(new TextEncoder().encode('ignored'));
      return {exitCode:0};
    }
    await new Promise<void>(resolve => {
      const abort = () => { aborted = true; resolve(); };
      options!.signal!.addEventListener('abort', abort, {once:true});
      if (options!.signal!.aborted) abort();
    });
    options!.signal!.throwIfAborted();
    return {exitCode:0};
  });
  assert.equal(aborted, true);
  assert.deepEqual(result, {exitCode:0, stdout:'inherited\nnull SIGTERM\n', stderr:''});
});

test('process.exit cancels and joins active virtual children', async () => {
  let retired = false;
  const result = await run(`
    const child = require('child_process').spawn('wait');
    child.on('spawn', () => process.exit(6));
  `, async (_name, _args, options) => {
    options!.onLaunch?.();
    try {
      await collectBytes(options!.stdin!, {maxBytes:100,signal:options!.signal!});
      return {exitCode:0};
    } finally { retired = true; }
  });
  assert.equal(retired,true);
  assert.deepEqual(result, {exitCode:6,stdout:'',stderr:''});
});

test('AbortSignal cancels a child, emits AbortError and leaves the parent usable', async () => {
  const result = await run(`
    const controller = new AbortController();
    const child = require('child_process').spawn('wait', {signal:controller.signal});
    child.on('error', error => console.log(error.name, error.code));
    child.on('spawn', () => controller.abort());
    child.on('close', () => console.log('closed'));
  `, async (_name, _args, options) => {
    options!.onLaunch?.();
    await collectBytes(options!.stdin!, {maxBytes:100,signal:options!.signal!});
    return {exitCode:0};
  });
  assert.deepEqual(result, {exitCode:0,stdout:'AbortError ABORT_ERR\nclosed\n',stderr:''});
});

test('queued child stdin remains bounded across multiple children', async () => {
  const result = await run(`
    const cp = require('child_process');
    for (let index = 0; index < 2; index++) {
      const child = cp.spawn('wait');
      child.stdin.on('error', () => {});
      child.stdin.write(new Uint8Array(40));
    }
  `, async (_name, _args, options) => {
    options!.onLaunch?.();
    await new Promise<void>(resolve => {
      const abort = () => resolve();
      options!.signal!.addEventListener('abort', abort, {once:true});
      if (options!.signal!.aborted) abort();
    });
    return {exitCode:0};
  }, {limits:{fileBytes:64}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/child input limit exceeded/);
});
