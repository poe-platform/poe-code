import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createQuotaFuseFileSystem } from '@poe-code/safe-fs/fs/quota';
import { readFuseFile, writeFuseFile, statFusePath, symlinkFusePath, mkdirFusePath } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, createIdentifyCommand, createImagemagickCommands, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

test('upstream configuration reports bundled delegates without missing-file warnings', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createMagickCommand().execute({ command: 'magick', args: ['-list', 'configure'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.match(Buffer.concat(stdout).toString(), /^DELEGATES\s+.*\blcms\b/m);
  } finally { await fs.destroy(); }
});

test('12-megapixel HDRI images fit bounded memory without oversized scratch files', async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(memory, { maxFileBytes: 100 * 1024 * 1024 });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'magick', fs, cwd: '/', env: { TMPDIR: '/scratch' }, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000) };
  const command = createMagickCommand({ limits: { memoryBytes: 512 * 1024 * 1024 } });
  try {
    await mkdirFusePath(fs, '/scratch');
    for (const args of [
      ['-size', '4000x3000', 'gradient:red-blue', '/large.png'],
      ['/large.png', '-resize', '800x600', '/small.png'],
    ]) {
      const result = await command.execute({ ...context, args });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    }
    const result = await createIdentifyCommand().execute({ ...context, command: 'identify', args: ['-format', '%wx%h', '/small.png'] });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).toString(), '800x600');
    assert.equal(Buffer.concat(stderr).toString(), '');
  } finally { await memory.destroy(); }
});

test('command aliases dispatch their upstream CLI and preserve comparison status', async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  const context = { fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  const commands = new Map(createImagemagickCommands().map(command => [command.name, command]));
  try {
    for (const [name, args, expected] of [
      ['convert', ['-size', '2x2', 'xc:red', '/red.png'], 0],
      ['convert', ['-resize', '1x1', '/red.png', '/legacy.png'], 0],
      ['mogrify', ['-resize', '1x1', '/red.png'], 0],
      ['montage', ['/red.png', '/red.png', '-geometry', '+0+0', '/tiles.png'], 0],
      ['composite', ['/red.png', '/tiles.png', '/composite.png'], 0],
      ['compare', ['/tiles.png', '/composite.png', 'null:'], 0],
      ['convert', ['-size', '1x1', 'xc:blue', '/blue.png'], 0],
      ['compare', ['/red.png', '/blue.png', 'null:'], 1],
    ] as const) {
      stderr.length = 0;
      const result = await commands.get(name)!.execute({ ...context, command: name, args });
      assert.equal(result.exitCode, expected, name + ': ' + Buffer.concat(stderr).toString());
      if (name === 'convert') assert.equal(Buffer.concat(stderr).toString(), '');
    }
  } finally { await fs.destroy(); }
});

test('native ImageMagick creates, transforms and inspects virtual images', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  try {
    const created = await createMagickCommand().execute({ ...context, args: ['-size', '16x8', 'xc:red', '/source.png'] });
    assert.equal(created.exitCode, 0, Buffer.concat(stderr).toString());
    await symlinkFusePath(fs, '/source.png', '/link.png');
    const resized = await createMagickCommand().execute({ ...context, args: ['/link.png', '-resize', '50%', '/small.png'] });
    assert.equal(resized.exitCode, 0, Buffer.concat(stderr).toString());
    const result = await createIdentifyCommand().execute({ ...context, command: 'identify', args: ['-format', '%wx%h', '/small.png'] });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).toString(), '8x4');
    assert.ok((await statFusePath(fs, '/source.png')).size > 0n);
    assert.deepEqual(Array.from((await readFuseFile(fs, '/small.png')).slice(0, 8)), [137,80,78,71,13,10,26,10]);
  } finally { await fs.destroy(); }
});

test('SVG linear gradients use their default horizontal extent', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    for (const prefix of ['', 's:']) {
      stdout.length = 0;
      const source = `<${prefix}svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg" width="40" height="30"><${prefix}defs><${prefix}linearGradient id="paint"><${prefix}stop offset="0" stop-color="red"/><${prefix}stop offset="1" stop-color="blue"/></${prefix}linearGradient></${prefix}defs><${prefix}rect width="40" height="30" fill="url(#paint)"/></${prefix}svg>`;
      await writeFuseFile(fs, '/gradient.svg', new TextEncoder().encode(source));
      const result = await createMagickCommand().execute({ command: 'magick', args: ['/gradient.svg', '-depth', '8', 'rgb:-'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000) });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const pixels = Buffer.concat(stdout);
      assert.equal(pixels.length, 40 * 30 * 3);
      assert.ok(pixels[0]! >= 250 && pixels[2]! <= 5);
      assert.ok(pixels[117]! <= 7 && pixels[119]! >= 248, 'right edge must be blue: ' + prefix);
    }
  } finally { await fs.destroy(); }
});

test('native wildcard expansion enumerates the virtual directory', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  try {
    await mkdirFusePath(fs, '/images');
    assert.equal((await createMagickCommand().execute({ ...context,
      args: ['-size', '2x3', 'xc:red', '/images/one.png'] })).exitCode, 0);
    const result = await createIdentifyCommand().execute({ ...context, command: 'identify', args: ['-format', '%f:%wx%h', '/images/*.png'] });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).toString(), 'one.png:2x3');
  } finally { await fs.destroy(); }
});

test('linear memory is bounded and its invocation reservation retires after failure', async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  let reserved = 0, released = 0;
  try {
    const result = await createMagickCommand({ limits: { memoryBytes: 32 * 1024 * 1024 } }).execute({
      command: 'magick', args: ['-limit', 'disk', '0', '-size', '4096x4096', 'xc:red', 'null:'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000),
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { released += bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(Buffer.concat(stderr).toString().toLowerCase().includes('cache') || Buffer.concat(stderr).toString().toLowerCase().includes('memory'));
    assert.ok(reserved >= 32 * 1024 * 1024 + 2 * 65536);
    assert.equal(released, reserved);
  } finally { await fs.destroy(); }
});

for (const reason of [new Error('staging memory refused'), undefined]) test(`staging allocation preserves caller memory refusal and existing output: ${reason}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let live = 0;
  try {
    await writeFuseFile(fs, '/output', new TextEncoder().encode('KEEP'));
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: 'magick', args: ['-size', '1x1', 'xc:red', '-depth', '8', 'rgba:/output'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
      stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) {
        if (bytes !== 65536 && bytes < 32 * 1024 * 1024) throw reason;
        live += bytes; return () => { live -= bytes; };
      } },
    })), error => error === reason);
    assert.equal(live, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/output')), 'KEEP');
  } finally { await fs.destroy(); }
});

test('binary output and input stay byte exact through shell streams', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createMagickCommand().execute({ command: 'magick', args: ['-size', '1x1', '-depth', '8', 'rgb:-', 'rgba:-'],
      fs, cwd: '/', env: {}, stdin: toByteSource(Uint8Array.of(0, 128, 255)),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.deepEqual(Array.from(Buffer.concat(stdout)), [0, 128, 255, 255]);
  } finally { await fs.destroy(); }
});

test('embedded fonts and image codecs work without host configuration', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  try {
    const caption = await createMagickCommand().execute({ ...context,
      args: ['-size', '48x24', '-font', 'helvetica', '-pointsize', '12', 'caption:Hello', '/caption.png'] });
    assert.equal(caption.exitCode, 0, Buffer.concat(stderr).toString());
    for (const format of ['jpeg', 'gif', 'webp', 'bmp', 'tiff', 'heic', 'avif', 'exr']) {
      const encoded = await createMagickCommand().execute({ ...context,
        args: ['-size', '16x8', 'xc:red', '-depth', '8', '/image.' + format] });
      assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
      stdout.length = 0;
      const decoded = await createIdentifyCommand().execute({ ...context, command: 'identify',
        args: ['-format', '%wx%h', '/image.' + format] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stdout).toString(), '16x8');
    }
  } finally { await fs.destroy(); }
});

test('SVG input renders through the virtual filesystem', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/image.svg', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"><rect width="2" height="1" fill="red"/></svg>'));
    const result = await createMagickCommand().execute({ command: 'magick', args: ['/image.svg', '-depth', '8', 'rgba:-'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.deepEqual(Array.from(Buffer.concat(stdout)), [255, 0, 0, 255, 255, 0, 0, 255]);
  } finally { await fs.destroy(); }
});

test('cancelling blocked input retires the worker and closes its iterator', { timeout: 5000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  const abort = new AbortController();
  const reason = new Error('cancel blocked pixels');
  let returned = false;
  try {
    const result = createMagickCommand().execute({ command: 'magick', args: ['-size', '1x1', '-depth', '8', 'rgb:-', 'null:'],
      fs, cwd: '/', env: {}, stdin: {
        [Symbol.asyncIterator]() { return {
          next() { abort.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
          async return() { returned = true; return { done: true as const, value: undefined }; },
        }; },
      }, stdout: { async write() {} }, stderr: { async write() {} }, signal: abort.signal });
    await assert.rejects(Promise.resolve(result), error => error === reason);
    assert.equal(returned, true);
  } finally { await fs.destroy(); }
});

test('embedded configuration is read-only', async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  try {
    const result = await createMagickCommand().execute({ command: 'magick', args: ['-size', '1x1', 'xc:red', 'png:/.media-runtime/policy.xml'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 1);
    assert.match(Buffer.concat(stderr).toString(), /unable to open image/);
    await assert.rejects(readFuseFile(fs, '/.media-runtime/policy.xml'));
  } finally { await fs.destroy(); }
});

test('PDF pages render at the requested density with page selection', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  try {
    const written = await createMagickCommand().execute({ ...context,
      args: ['-size', '12x8', 'xc:red', 'xc:blue', '/pages.pdf'] });
    assert.equal(written.exitCode, 0, Buffer.concat(stderr).toString());
    const rendered = await createMagickCommand().execute({ ...context,
      args: ['-density', '144', '/pages.pdf[1]', '-depth', '8', 'rgba:-'] });
    assert.equal(rendered.exitCode, 0, Buffer.concat(stderr).toString());
    const pixels = Buffer.concat(stdout);
    assert.equal(pixels.length, 24 * 16 * 4);
    assert.deepEqual(Array.from(pixels.subarray(0, 4)), [0, 0, 255, 255]);
    const pages = await createMagickCommand().execute({ ...context,
      args: ['-density', '72', '/pages.pdf', '/page-%d.png'] });
    assert.equal(pages.exitCode, 0, Buffer.concat(stderr).toString());
    for (const page of [0, 1]) assert.ok((await readFuseFile(fs, `/page-${page}.png`)).length > 0);
  } finally { await fs.destroy(); }
});
