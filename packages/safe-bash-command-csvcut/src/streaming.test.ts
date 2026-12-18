import assert from 'node:assert/strict';
import test from 'node:test';
import { cutCsv } from './behavior.js';
import { csvcut } from './command.js';
import type { CommandContext } from 'safe-bash-contracts/command';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('projection yields the header and each row before advancing an unending producer', async () => {
  let pulled = 0, retired = 0;
  const source = async function* () {
    try {
      yield encoder.encode('id,name\n');
      while (true) {
        assert.ok(++pulled <= 2, 'input advanced before its output was consumed');
        yield encoder.encode(`${pulled},Ada\n`);
      }
    } finally { retired++; }
  };
  const stream = cutCsv(source, { include: 'name,id' }, { signal: new AbortController().signal });
  try {
    assert.equal(decoder.decode((await stream.next()).value!), 'name,id\n');
    assert.equal(pulled, 0);
    assert.equal(decoder.decode((await stream.next()).value!), 'Ada,1\n');
    assert.equal(pulled, 1);
    assert.equal(decoder.decode((await stream.next()).value!), 'Ada,2\n');
    assert.equal(pulled, 2);
  } finally { await stream.return(); }
  assert.equal(retired, 1);
});

test('late parser errors preserve complete rows from the same producer chunk', async () => {
  for (const suffix of ['toolong\n', '"bad']) {
    let retired = 0;
    const source = async function* () {
      try { yield encoder.encode('a,b\nx,y\n' + suffix); }
      finally { retired++; }
    };
    let output = '';
    await assert.rejects(async () => {
      for await (const bytes of cutCsv(source, {
        include: '2,1', dialect: { profile: 'utf8-sig-strict-v1', fieldCharacters: 4 }
      }, { signal: new AbortController().signal })) output += decoder.decode(bytes);
    }, { code: 'INPUT' });
    assert.equal(output, 'b,a\ny,x\n');
    assert.equal(retired, 1);
  }
});

test('CLI and SDK write valid rows before reporting a late field error and retire input', async () => {
  for (const sdk of [false, true]) {
    let output = '', errors = '', retired = 0;
    const context = {
      command: 'csvcut', args: ['-c2,1', '-z4'], cwd: '/', env: {},
      signal: new AbortController().signal, fs: {}, registerCleanup() {},
      stdin: (async function* () {
        try {
          yield encoder.encode('a,b\nx,y\n');
          assert.equal(output, 'b,a\ny,x\n');
          yield encoder.encode('toolong,z\n');
        } finally { retired++; }
      })(),
      stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { errors += decoder.decode(bytes); } }
    } as unknown as CommandContext;
    const result = await csvcut(context, sdk ? { include: '2,1', dialect: { fieldCharacters: 4 } } : undefined);
    assert.equal(result.exitCode, 1);
    assert.equal(output, 'b,a\ny,x\n');
    assert.equal(errors, 'FieldSizeLimitError: CSV contains a field longer than the maximum length of 4 characters on line 3. Try raising the maximum with the field_size_limit parameter, or try setting quoting=csv.QUOTE_NONE.\n');
    assert.equal(retired, 1);
  }
});


test('multibyte input preserves completed rows before a later error', async () => {
  let output = '';
  const source = async function* () { yield Buffer.from('a,b\nx,y\ntoolong,z\n', 'utf16le'); };
  await assert.rejects(async () => {
    for await (const bytes of cutCsv(source, {
      include: '2,1', dialect: { encoding: 'utf-16-le', fieldCharacters: 4 }
    }, { signal: new AbortController().signal })) output += decoder.decode(bytes);
  }, { code: 'INPUT' });
  assert.equal(output, 'b,a\ny,x\n');
});
