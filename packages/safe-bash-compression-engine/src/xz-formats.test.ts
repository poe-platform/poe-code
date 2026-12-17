import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOptionsParser, formats } from './options.js';
import { boundedCodec } from './bounded-codec.js';
import { CodecReader } from './codec.js';

const parse = createOptionsParser([{ ...formats.xz, format: 'xz', names: ['xz', 'unxz', 'xzcat'] }]);

test('XZ format spellings normalize alone and accept decode-only lzip', () => {
  for (const flags of [['--format=alone'], ['--format', 'alone'], ['-Falone'], ['-F', 'alone']]) {
    assert.equal(parse('xz', flags).xzFormat, 'lzma');
    assert.throws(() => parse('xz', [...flags, '--check=crc32']));
  }
  assert.equal(parse('xz', ['-d', '--format=lzip']).xzFormat, 'lzip');
  assert.equal(parse('xz', ['-Flzip', '-t']).xzFormat, 'lzip');
  assert.throws(() => parse('xz', ['--format=lzip']));
});

test('bounded XZ codec decodes lzip and enforces the selected container', async () => {
  const bytes = Buffer.from('4c5a4950010c00341949ee8de9148a6a3e85ea81aa9ffffdee7000284db3210b000000000000002f00000000000000', 'hex');
  for (const xzFormat of ['auto', 'lzip', 'xz'] as const) {
    const signal = new AbortController().signal;
    const reader = new CodecReader((async function* () { yield bytes; })(), signal);
    const output = boundedCodec(reader, { format: 'xz', xzFormat, decompress: true, level: 6 }, signal);
    const collect = async () => { const parts = []; for await (const part of output) parts.push(part); return Buffer.concat(parts); };
    if (xzFormat === 'xz') await assert.rejects(collect());
    else assert.deepEqual(await collect(), Buffer.from('hello lzip\n'));
  }
});
