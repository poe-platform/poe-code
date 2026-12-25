import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from './index.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/dash-local.json', import.meta.url), 'utf8')) as {
  files: Record<string, string>;
  packets: { pts: number; dts: number; size: string; flags: string }[];
};

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

test('DASH reads local init and media segments through SafeFS', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'ffprobe', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  try {
    await mkdirFusePath(fs, '/media');
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, '/media/' + name, Buffer.from(bytes, 'base64'));
    }
    for (const format of [['-f', 'dash'], []]) {
      stdout.length = 0;
      const result = await createFfprobeCommand().execute({ ...context,
        args: [...format, '-show_streams', '-show_packets', '-of', 'json', '/media/manifest.mpd'] });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const report = JSON.parse(Buffer.concat(stdout).toString());
      assert.equal(report.streams.length, 1);
      assert.equal(report.streams[0].codec_name, 'h264');
      assert.equal(report.streams[0].width, 32);
      assert.equal(report.streams[0].height, 32);
      assert.deepEqual(report.packets.map(({ pts, dts, size, flags }: typeof fixture.packets[number]) =>
        ({ pts, dts, size, flags })), fixture.packets);
    }
    stdout.length = 0;
    const decoded = await createFfmpegCommand().execute({ ...context, command: 'ffmpeg',
      args: ['-v', 'error', '-f', 'dash', '-i', '/media/manifest.mpd', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'] });
    assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).length, 6 * 32 * 32);
    assert.equal(Buffer.concat(stderr).toString(), '');
  } finally { await fs.destroy(); }
});

for (const [limits, diagnostic] of [
  [{ maxOutputBytes: 128 }, 'output limit exceeded'],
  [{ maxInputBytes: 2500 }, 'input limit exceeded'],
] as const) test(`DASH enforces ${diagnostic} and releases its memory reservation`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  let reservation = 0;
  try {
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, '/' + name, Buffer.from(bytes, 'base64'));
    }
    const result = await createFfprobeCommand({ limits }).execute({
      command: 'ffprobe', args: ['-f', 'dash', '-show_packets', '-of', 'json', '/manifest.mpd'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000),
      memoryBudget: { reserve(bytes) { reservation += bytes; return () => { reservation -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(Buffer.concat(stderr).toString().includes(diagnostic), Buffer.concat(stderr).toString());
    assert.equal(reservation, 0);
  } finally { await fs.destroy(); }
});

test('DASH rejects missing local initialization data without enabling network protocols', async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [], stdout: Uint8Array[] = [];
  const context = { command: 'ffprobe', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  try {
    await writeFuseFile(fs, '/manifest.mpd', Buffer.from(fixture.files['manifest.mpd']!, 'base64'));
    const missing = await createFfprobeCommand().execute({ ...context, args: ['-f', 'dash', '/manifest.mpd'] });
    assert.notEqual(missing.exitCode, 0);
    assert.match(Buffer.concat(stderr).toString(), /Error when loading first fragment of playlist/);
    const protocols = await createFfprobeCommand().execute({ ...context, args: ['-protocols'] });
    assert.equal(protocols.exitCode, 0);
    const names = Buffer.concat(stdout).toString().split(/\s+/);
    for (const name of ['http', 'https', 'tcp', 'udp', 'ftp']) assert.ok(!names.includes(name), name);
    assert.ok(names.includes('file'));
  } finally { await fs.destroy(); }
});
