import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import {
  createMemoryFuseFileSystem, mkdirFusePath, setattrFusePath, writeFuseFile,
  type FuseFileSystem, type FuseFileHandle,
} from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createFontconfigCommands, preloadFontconfigWasm, type FontconfigLimits } from './index.js';

const mono = gunzipSync(readFileSync(new URL('./fixtures/DejaVuSansMono.ttf.gz', import.meta.url)));
const sans = readFileSync(new URL('../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf', import.meta.url));

async function scan(files: Uint8Array[], options: {
  size?: bigint;
  signal?: AbortSignal;
  onRead?: () => void;
  memoryBudget?: CommandContext['memoryBudget'];
  limits?: Partial<FontconfigLimits>;
} = {}) {
  await preloadFontconfigWasm(new URL('../dist/runtime/', import.meta.url));
  const fs = createMemoryFuseFileSystem();
  let reads = 0, bytesRead = 0, maxRead = 0;
  const handles = new Set<FuseFileHandle>();
  try {
    await mkdirFusePath(fs, '/fonts');
    await mkdirFusePath(fs, '/catalog');
    await mkdirFusePath(fs, '/cache');
    await writeFuseFile(fs, '/fonts.conf', new TextEncoder().encode(
      '<fontconfig><dir>/catalog</dir><cachedir>/cache</cachedir></fontconfig>'));
    const paths = files.map((_, i) => `/fonts/${i}.ttf`);
    for (const [i, bytes] of files.entries()) await writeFuseFile(fs, paths[i]!, bytes);
    if (options.size !== undefined) await setattrFusePath(fs, paths[0]!, { size: options.size });
    const observed = new Proxy(fs, { get(target, key) {
      if (key === 'read') return async (...args: Parameters<FuseFileSystem['read']>) => {
        reads++;
        maxRead = Math.max(maxRead, args[3]);
        options.onRead?.();
        const bytes = await target.read(...args);
        bytesRead += bytes.length;
        return bytes;
      };
      if (key === 'open') return async (...args: Parameters<FuseFileSystem['open']>) => {
        const handle = await target.open(...args);
        handles.add(handle);
        return handle;
      };
      if (key === 'release') return async (...args: Parameters<FuseFileSystem['release']>) => {
        await target.release(...args);
        handles.delete(args[1]);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    let stdout = '', stderr = '';
    const result = await createFontconfigCommands(options.limits ? { limits: options.limits } : {}).find(c => c.name === 'fc-scan')!.execute({
      command: 'fc-scan', args: ['--format', '%{family}\\n%{style}\\n', ...paths],
      fs: observed, cwd: '/', env: { FONTCONFIG_FILE: '/fonts.conf' }, stdin: toByteSource(''),
      signal: options.signal ?? AbortSignal.timeout(10000),
      ...(options.memoryBudget ? { memoryBudget: options.memoryBudget } : {}),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { stdout, stderr, exitCode: result.exitCode, reads, bytesRead, maxRead };
  } finally {
    assert.equal(handles.size, 0, 'all guest file handles must be released');
    await fs.destroy();
  }
}

test('reuses Mono metrics without repeated filesystem bridge reads', async t => {
  const result = await scan([mono]);
  assert.equal(result.stdout, 'DejaVu Sans Mono\nBook\n');
  assert.equal(result.stderr, '');
  assert.equal(result.exitCode, 0);
  t.diagnostic(JSON.stringify(result));
  assert.ok(result.reads < 100, `${result.reads} reads for one font`);
  assert.ok(result.bytesRead < 2 * 1024 * 1024, `${result.bytesRead} bytes transferred`);
  assert.ok(result.maxRead <= 65536);
});

test('streams a valid 160 MiB padded font within the 128 MiB guest ceiling', async () => {
  const result = await scan([mono], { size: 160n * 1024n * 1024n });
  assert.equal(result.stdout, 'DejaVu Sans Mono\nBook\n');
  assert.equal(result.stderr, '');
  assert.equal(result.exitCode, 0);
  assert.ok(result.reads < 100);
  assert.ok(result.maxRead <= 65536);
});

test('padded fonts have no default input quota', async () => {
  const result = await scan([mono], { size: 257n * 1024n * 1024n });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'DejaVu Sans Mono\nBook\n');
  assert.equal(result.stderr, '');
});

test('buffered reads still charge the entire file against caller input admission', async () => {
  const result = await scan([mono], { limits: { maxInputBytes: mono.length - 1 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Media input limit exceeded/);
});

// Native Fontconfig 2.15.0 recordings; CI never invokes a host font tool.
for (const [name, files, stdout, exitCode] of [
  ['ordinary TrueType', [sans], 'DejaVu Sans\nBook\n', 0],
  ['multiple files', [sans, mono], 'DejaVu Sans\nBook\nDejaVu Sans Mono\nBook\n', 0],
  ['TrueType collection', [gunzipSync(readFileSync(new URL('./fixtures/two-face.ttc.gz', import.meta.url)))],
    'DejaVu Sans\nBook\nDejaVu Sans Mono\nBook\n', 0],
  ['CFF OpenType', [gunzipSync(readFileSync(new URL('./fixtures/cff.otf.gz', import.meta.url)))],
    'Nimbus Sans\nRegular\n', 0],
  ['family and style aliases', [readFileSync(new URL(
    '../../safe-bash-rust/tests/fixtures/fc-scan/Lato-Medium.ttf', import.meta.url))],
    'Lato,Lato Medium\nMedium,Regular\n', 0],
  ['empty', [new Uint8Array()], '', 1],
  ['truncated', [mono.subarray(0, 128)], '', 1],
  ['not a font', [new TextEncoder().encode('not a font\n')], '', 1],
] as const) {
  test(`preserves native output for ${name}`, async () => {
    const result = await scan([...files]);
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode },
      { stdout, stderr: '', exitCode });
    assert.ok(result.maxRead <= 65536);
  });
}

for (const memoryBytes of [undefined, 32 * 1024 * 1024, Infinity]) test(`cancellation releases file handles and the guest memory reservation: ${memoryBytes}`, async () => {
  const controller = new AbortController();
  const reason = new Error('stop font scan');
  let reserved = 0, released = 0;
  await assert.rejects(scan([mono], {
    signal: controller.signal,
    ...(memoryBytes === undefined ? {} : { limits: { memoryBytes } }),
    onRead() { controller.abort(reason); },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { released += bytes; }; } },
  }), error => error === reason);
  assert.equal(reserved, Math.min(memoryBytes ?? Infinity, 128 * 1024 * 1024) + 2 * 65536);
  assert.equal(released, reserved);
});
