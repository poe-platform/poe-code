import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, it } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFfmpegCommand, preloadFfmpegWasm, type FfmpegCommandsOptions } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));
const device = ['-init_hw_device', 'vulkan=sw:0,linear_images=1', '-filter_hw_device', 'sw'];
const dual = ['-init_hw_device', 'vulkan=a:0,linear_images=1', '-init_hw_device', 'vulkan=b:0,linear_images=0'];
const transfer = 'hwupload,hwdownload,format=rgba';

function pixels(width: number, height: number, frames: number) {
  return Buffer.from(Array.from({ length: width * height * frames * 4 }, (_, i) =>
    (23 * (Math.floor(i / 4) % width) + 11 * (Math.floor(i / (4 * width)) % height) +
      37 * (i % 4) + 53 * Math.floor(i / (4 * width * height))) % 256));
}

async function run(filter = transfer, width = 16, height = 16, frames = 1,
  globalArgs = device, options?: FfmpegCommandsOptions, filterOption = '-vf', input = pixels(width, height, frames)) {
  const fs = createMemoryFuseFileSystem();
  let stderr = '', reserved = 0, peak = 0;
  try {
    await writeFuseFile(fs, '/in', input);
    await writeFuseFile(fs, '/out', new TextEncoder().encode('KEEP'));
    const result = await createFfmpegCommand(options).execute({
      command: 'ffmpeg', args: ['-y', '-v', 'error', ...globalArgs, '-f', 'rawvideo', '-pixel_format', 'rgba',
        '-video_size', `${width}x${height}`, '-framerate', '4', '-i', '/in', filterOption, filter,
        '-pix_fmt', 'rgba', '-bitexact', '-f', 'rawvideo', '/out'],
      fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; peak = Math.max(peak, reserved); return () => { reserved -= bytes; }; } }
    });
    assert.equal(reserved, 0);
    return { ...result, stderr, bytes: await readFuseFile(fs, '/out'), peak };
  } finally { await fs.destroy(); }
}

// Recorded FFmpeg 7.0.2 Lavapipe two-frame chart and device-selection diagnostics.
const chart = Buffer.from(Array.from({ length: 2048 }, (_, i) =>
  (17 * (Math.floor(i / 4) % 16) + 9 * (Math.floor(i / 64) % 16) +
    57 * (i % 4) + 13 * Math.floor(i / 1024)) % 256));
const reverse = [...dual.slice(2), ...dual.slice(0, 2)];
for (const [name, args, selected] of [
  ['dual', dual, 'b'],
  ['dual-reverse', reverse, 'a'],
  ['dual-first', [...dual, '-filter_hw_device', 'a'], ''],
  ['dual-last', [...dual, '-filter_hw_device', 'b'], ''],
  ['reverse-first', [...reverse, '-filter_hw_device', 'b'], ''],
  ['single', dual.slice(0, 2), ''],
] as const) {
  it(`matches recorded software device selection: ${name}`, async () => {
    const result = await run(transfer, 16, 16, 2, ['-v', 'warning', ...args], {}, '-vf', chart);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(createHash('sha256').update(result.bytes).digest('hex'),
      '29495019e73e8f9524d7ebfe1958419538d5511f05eb7dd0e55a200d5faac656');
    const deviceWarnings = result.stderr.split('\n').filter(line => line.includes('hardware devices.'));
    assert.deepEqual(deviceWarnings, selected ? [`There are 2 hardware devices. device ${selected} of type vulkan is picked for filters by default. Set hardware device explicitly with the filter_hw_device option if device ${selected} is not usable for filters.`] : []);
  });
}

it('rejects an undefined selection with multiple registered devices', async () => {
  const result = await run(transfer, 16, 16, 2, [...dual, '-filter_hw_device', 'missing']);
  assert.notEqual(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(result.bytes), 'KEEP');
});

for (const level of ['quiet', 'error', 'fatal', '-8', '16', 'repeat+error']) {
  it(`suppresses the implicit device warning at loglevel ${level}`, async () => {
    const result = await run(transfer, 16, 16, 1, [...dual, '-loglevel', level]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(Buffer.from(result.bytes), pixels(16, 16, 1));
  });
}

it('resolves another device name and the filter:v alias', async () => {
  const result = await run(transfer, 16, 16, 1,
    ['-init_hw_device', 'vulkan=software:0,linear_images=1', '-filter_hw_device', 'software'], {}, '-filter:v');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(Buffer.from(result.bytes), pixels(16, 16, 1));
});

for (const args of [
  [], [...device.slice(0, 3), 'missing'], [...device, ...device.slice(0, 2)],
  ['-init_hw_device', 'cuda=sw:0', '-filter_hw_device', 'sw'],
  ['-init_hw_device', 'vulkan=sw:1,linear_images=1', '-filter_hw_device', 'sw'],
  ['-init_hw_device', 'vulkan=sw:0,typo=1', '-filter_hw_device', 'sw'],
  ['-init_hw_device', 'vulkan=:0,linear_images=1', '-filter_hw_device', ''],
]) {
  it(`retains upstream validation for unsupported devices: ${args.join(' ')}`, async () => {
    const result = await run(transfer, 16, 16, 1, args);
    assert.notEqual(result.exitCode, 0);
    assert.notEqual(result.stderr, '');
    assert.equal(new TextDecoder().decode(result.bytes), 'KEEP');
  });
}

for (const filter of ['hwupload', 'hwdownload,format=rgba', 'hwupload,hflip,hwdownload,format=rgba',
  'hwupload=derive_device=cuda,hwdownload,format=rgba', 'hwupload,hwdownload=typo=1,format=rgba',
  'hwmap,format=rgba', `${transfer},hwupload`, `drawtext=text='hwupload,hwdownload,format=rgba'`]) {
  it(`rejects unsupported transfer graphs without changing output: ${filter}`, async () => {
    const result = await run(filter);
    assert.notEqual(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(result.bytes), 'KEEP');
  });
}

it('preserves quoted and escaped commas in surrounding filters', async () => {
  const text = "drawtext=text='hwupload,hwdownload,format=rgba':fontsize=8:fontcolor=white,";
  const expression = "drawbox=x=if(gt(t\\,0)\\,1\\,0):y=0:w=2:h=2:color=red,";
  const control = await run(`${text}${expression}format=rgba`, 16, 16, 3, []);
  const result = await run(`${text}${expression}${transfer}`, 16, 16, 3);
  assert.equal(control.exitCode, 0, control.stderr);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.bytes, control.bytes);
});

it('keeps replay bounded and adds no frame storage to repeated transfers', async () => {
  const peaks: number[] = [];
  for (const frames of [1, 32]) {
    const result = await run(`loop=loop=-1:size=1,${transfer},${transfer},trim=end_frame=${frames}`,
      32, 32, 1, dual, { limits: { memoryBytes: 64 * 1024 * 1024 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(result.bytes), Buffer.concat(Array(frames).fill(pixels(32, 32, 1))));
    peaks.push(result.peak);
  }
  assert.ok(peaks[0]! > 0);
  assert.equal(peaks[1], peaks[0]);
});

it('retains file limits during software transfers', async () => {
  const result = await run(transfer, 32, 32, 3, dual, { limits: { maxFileBytes: 1024 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes('limit'), result.stderr);
});

it('releases admitted memory and preserves cancellation and admission rejection reasons', async () => {
  for (const cancel of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error('stop software transfer');
    let reserved = 0, writes = 0;
    try {
      await writeFuseFile(fs, '/in', pixels(16, 16, 1));
      const execution = createFfmpegCommand().execute({
        command: 'ffmpeg', args: ['-v', 'error', ...dual, '-f', 'rawvideo', '-pixel_format', 'rgba',
          '-video_size', '16x16', '-i', '/in', '-vf', `loop=loop=-1:size=1,${transfer}`,
          '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'],
        fs, cwd: '/', env: {}, signal: controller.signal, stdin: (async function* () {})(),
        stdout: { async write() { writes++; controller.abort(reason); } }, stderr: { async write() {} },
        memoryBudget: { reserve(bytes) {
          if (!cancel) throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      });
      await assert.rejects(Promise.resolve(execution), error => error === reason);
      assert.equal(reserved, 0);
      assert.equal(writes > 0, cancel);
    } finally { await fs.destroy(); }
  }
});

// Recorded FFmpeg 7.0.2 Lavapipe outputs; no host GPU or native reference invocation.
for (const [width, height, frames, plain, flipped] of [
  [16, 16, 1, "c3ef5706dad983a657a1563da56e28e9a3a2e83fc8ba8f505328a9e223a2aa06", "925faa512e3ab1cfb4a97038088c0c1c1ae0bdd369b69a4fce31f585ba977a93"],
  [16, 16, 3, "a6d005800af9ad8d99e447ada4e73a4868a39e07c69d97a3ea4f139fc1bffba6", "f88a3773cc6d475d601a076d1bf1f183833daf9924b81b7abd236d61d4259797"],
  [32, 16, 1, "7f0d8316923731f4b864a4b98dc41df9f465de4e0424f135e99037a74ee4fe4a", "b43026d2f58a936365807fe6c5b9a198007c6b6f8aca75c12f97fe5ae02c120c"],
  [32, 16, 3, "15d493afdbb8616ad5a3ac0f60ecccae7ddd3c4caf4e1d8e23fb195071480ee5", "1c8b92c57edd591133174d14c93b996cb7cbb9cae3d48a6016db66f773d5702f"],
  [32, 32, 1, "388e8161bba2871ad75d8d0a0e6a5d3759fc54c1f362f5a1206b8015e5519f70", "de0c4cdd8f49c9b24c7acac15262ebe83af78c2c83e7d8411e2ffb002bb2801b"],
  [32, 32, 3, "76bcfe88aa40dd3c5008c483e196389ed18273e489acf6f5dbca891821dfbe18", "1268e3882259194f449f8080cb957dfa6f3b0eb79641924f18e0fb19a2599bbd"]
] as const) {
  for (const [filter, hash] of [[transfer, plain], [`hflip,${transfer},vflip`, flipped]]) {
    it(`preserves recorded ${width}x${height}/${frames} RGBA bytes through ${filter}`, async () => {
      const result = await run(filter, width, height, frames);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(createHash("sha256").update(result.bytes).digest("hex"), hash);
    });
  }
}

