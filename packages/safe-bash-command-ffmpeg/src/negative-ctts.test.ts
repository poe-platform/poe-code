import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { Volume } from 'memfs';
import { createFfmpegCommand, createFfprobeCommand } from './index.js';
import { executeWithVolume } from './test-filesystem.test.js';

for (const fixture of ['signed', 'noedit']) it(`retains ${fixture} MP4 decode timestamps in stream-copy framecrc`, async () => {
  const bytes = readFileSync(new URL(`./fixtures/ctts-${fixture}.mp4`, import.meta.url));
  const volume = Volume.fromJSON({ '/in.mp4': bytes });
  let stdout = '', stderr = '';
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ['-v', 'error', '-copyts', '-i', '/in.mp4', '-c:v', 'copy', '-f', 'framecrc', '-'],
    cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  const pts = fixture === 'signed' ? [0, 300, 100, 200, 500, 400] : [200, 500, 300, 400, 700, 600];
  const dts = fixture === 'signed' ? [-100, 0, 100, 200, 300, 400] : [0, 100, 200, 300, 400, 500];
  const sizes = [724, 27, 19, 16, 51, 16];
  const checksums = ['0x699af9ef', '0x7a220a91', '0x48c209b1', '0x2415068c', '0x508e1a2e', '0x256a06af'];
  assert.ok(stdout.includes('#tb 0: 1/1000'));
  assert.deepEqual(stdout.trim().split('\n').filter(line => !line.startsWith('#')).map(line => line.split(',').map(value => value.trim())),
    pts.map((pt, i) => ['0', String(dts[i]), String(pt), '100', String(sizes[i]), checksums[i]]));
});

it('exposes corrected MP4 packet timing through the FFmpeg package FFprobe command', async () => {
  const volume = Volume.fromJSON({ '/in.mp4': readFileSync(new URL('./fixtures/ctts-signed.mp4', import.meta.url)) });
  let stdout = '', stderr = '';
  const result = await executeWithVolume(createFfprobeCommand(), {
    args: ['-v', 'error', '-show_packets', '-of', 'json', '/in.mp4'],
    cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(JSON.parse(stdout).packets[0].dts, -100);
});
