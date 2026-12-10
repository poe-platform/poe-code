import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, env: Record<string,string> = {}, options?: NodeCommandsOptions) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('debuglog snapshots the guest debug environment and skips formatting disabled messages', async () => {
  const result = await run(`
    const {debuglog}=require('util');process.env.NODE_DEBUG='*';
    const log=debuglog('avsc');console.log(log.enabled);
    log('%j',{toJSON(){throw new Error('disabled formatting ran');}});
    console.log(debuglog('other').enabled);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'false\nfalse\n');
  assert.equal(result.stderr, '');
});

test('debuglog selects literal comma-separated categories and star patterns case-insensitively', async () => {
  const result = await run(`
    const {debuglog}=require('util');
    for(const name of ['avsc:types','AVSC:io','net','neon','literal[1]','literal1','space',' space']){
      const log=debuglog(name);console.log(name+':'+log.enabled);log('value=%d %s',42,'café 😀');
    }
  `, { NODE_DEBUG: 'avsc:*,NET,literal[1], space' });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'avsc:types:true\nAVSC:io:true\nnet:true\nneon:false\nliteral[1]:true\nliteral1:false\nspace:false\n space:true\n');
  assert.equal(result.stderr, ['AVSC:TYPES','AVSC:IO','NET','LITERAL[1]',' SPACE'].map(name=>name+' 1: value=42 café 😀\n').join(''));
});

test('debuglog invokes its optimization callback lazily once and propagates callback errors', async () => {
  const result = await run(`
    const {debuglog}=require('util');let callbacks=0,fast;
    const log=debuglog('avsc',optimized=>{callbacks++;fast=optimized;console.log('callback',optimized.enabled);});
    console.log('enabled',log.enabled,callbacks);log('first');log('second');fast('third');console.log(callbacks);
    const broken=debuglog('avsc',()=>{throw new Error('debug callback failed');});
    try{broken('lost');}catch(error){console.log(error.message);}broken('recovered');
  `, { NODE_DEBUG: 'avsc' });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'enabled true 0\ncallback true\n1\ndebug callback failed\n');
  assert.equal(result.stderr, 'AVSC 1: first\nAVSC 1: second\nAVSC 1: third\nAVSC 1: recovered\n');
});

test('debuglog output obeys the fatal output budget and selections do not leak between invocations', async () => {
  const result = await run(`try{require('util').debuglog('avsc')('x'.repeat(100));}catch{}`, { NODE_DEBUG: '*' }, { limits: { outputBytes: 32 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /output limit exceeded/);
  const next = await run(`console.log(require('util').debuglog('avsc').enabled);`);
  assert.equal(next.exitCode, 0, next.stderr);
  assert.equal(next.stdout, 'false\n');
});
