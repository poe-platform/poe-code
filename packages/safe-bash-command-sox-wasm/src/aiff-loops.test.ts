import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createSoxCommand, preloadSoxWasm, type SoxLimits } from './index.js';
import fixtures from './aiff-loops.json' with { type: 'json' };

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

// Valid AIFF inputs and PCM recorded with SoX 14.4.2. Its MARK writer has
// incorrect counts/IDs, so compare loop semantics and require valid references.
function inspect(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
  assert.equal(data.toString('ascii', 0, 4), 'FORM');
  assert.equal(data.readUInt32BE(4), data.length - 8);
  const chunks = new Map<string, Buffer>();
  for (let offset = 12; offset < data.length;) {
    const size = data.readUInt32BE(offset + 4);
    const end = offset + 8 + size;
    assert.ok(end + size % 2 <= data.length);
    chunks.set(data.toString('ascii', offset, offset + 4), data.subarray(offset + 8, end));
    offset = end + size % 2;
  }
  const sound = chunks.get('SSND')!;
  const pcm = sound.subarray(8 + sound.readUInt32BE(0));
  const samples = Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16BE(i * 2));
  const markers = new Map<number, number>();
  const mark = chunks.get('MARK');
  if (mark) {
    let offset = 2;
    for (let i = 0; i < mark.readUInt16BE(0); i++) {
      const id = mark.readUInt16BE(offset);
      assert.ok(id > 0 && !markers.has(id), 'unique nonzero marker ID');
      markers.set(id, mark.readUInt32BE(offset + 2));
      const nameSize = 1 + mark[offset + 6]!;
      offset += 6 + nameSize + nameSize % 2;
    }
    assert.equal(offset, mark.length, 'MARK count covers every physical marker');
  }
  const inst = chunks.get('INST');
  const loops = [8, 14].map(offset => {
    if (!inst || !inst.readUInt16BE(offset)) return null;
    const start = markers.get(inst.readUInt16BE(offset + 2));
    const end = markers.get(inst.readUInt16BE(offset + 4));
    assert.notEqual(start, undefined, 'loop start references a marker');
    assert.notEqual(end, undefined, 'loop end references a marker');
    return { mode: inst.readUInt16BE(offset), start, end };
  });
  return { samples, loops, instrument: inst && [inst[0], inst[2], inst[3]], markers: markers.size };
}

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], limits: Partial<SoxLimits> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({ command: 'sox', args: ['-D', '-R', ...args],
    fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

for (const kind of Object.keys(fixtures) as (keyof typeof fixtures)[]) {
  test(`AIFF ${kind} retains PCM and only active instrument loops`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const source = Buffer.from(fixtures[kind], 'hex');
      const expected = inspect(source);
      const active = expected.loops.filter(Boolean).length;
      await writeFuseFile(fs, '/in.aiff', source);
      for (const effects of [[], ['reverse'], ['gain', '-6']]) {
        const result = await run(fs, ['/in.aiff', '/out.aiff', ...effects]);
        assert.equal(result.exitCode, 0, result.stderr);
        const actual = inspect(await readFuseFile(fs, '/out.aiff'));
        assert.deepEqual(actual, { ...expected,
          samples: effects[0] === 'reverse' ? [...expected.samples].reverse()
            : effects[0] === 'gain' ? expected.samples.map(value => Math.round(value * 10 ** (-6 / 20)))
              : expected.samples,
          instrument: active ? [64, 5, 110] : undefined, markers: 2 * active });
        if (effects.length === 0) {
          const second = await run(fs, ['/out.aiff', '/again.aiff']);
          assert.equal(second.exitCode, 0, second.stderr);
          assert.deepEqual(inspect(await readFuseFile(fs, '/again.aiff')), actual, 'valid second copy');
        }
      }
      assert.ok(source.equals(await readFuseFile(fs, '/in.aiff')));
    } finally { await fs.destroy(); }
  });
}

test('AIFF loop metadata shares input, output and operation limits', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const source = Buffer.from(fixtures.both, 'hex');
    await writeFuseFile(fs, '/in.aiff', source);
    const normal = await run(fs, ['/in.aiff', '-t', 'aiff', '-']);
    assert.equal(normal.exitCode, 0, normal.stderr);
    for (const limits of [{ maxInputBytes: source.length - 1 }, { maxOutputBytes: normal.stdout.length - 1 }, { maxOperations: 1 }]) {
      const rejected = await run(fs, ['/in.aiff', '-t', 'aiff', '-'], limits);
      assert.notEqual(rejected.exitCode, 0);
      assert.ok(rejected.stderr.includes('limit exceeded'), rejected.stderr);
    }
    const exact = await run(fs, ['/in.aiff', '-t', 'aiff', '-'], { maxOutputBytes: normal.stdout.length });
    assert.equal(exact.exitCode, 0, exact.stderr);
    assert.deepEqual(exact.stdout, normal.stdout);
    await writeFuseFile(fs, '/out.aiff', Buffer.from('sentinel'));
    const rejected = await run(fs, ['/in.aiff', '/out.aiff'], { maxInputBytes: source.length - 1 });
    assert.notEqual(rejected.exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, '/out.aiff')).toString(), 'sentinel');
    assert.ok(source.equals(await readFuseFile(fs, '/in.aiff')));
  } finally { await fs.destroy(); }
});
