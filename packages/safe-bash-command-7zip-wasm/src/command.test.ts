import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath, writeFuseFile, readlinkFusePath, mkdirFusePath } from '@poe-code/safe-fs/runtime-core';
import hardLinks from './fixtures/hard-links.json' with { type: 'json' };
import { toByteSource, type CommandDefinition, type CommandContext } from 'safe-bash-contracts';
import { createSevenZipCommand, createSevenZipCommands, preloadSevenZipWasm, sevenZipCommands } from './index.js';

before(() => preloadSevenZipWasm(new URL('../dist/runtime/', import.meta.url)));

for (const format of ['tar', 'wim'] as const) {
  test(`${format} extraction preserves native hard links and symbolic links in a relative output directory`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/work');
      await writeFuseFile(fs, '/work/archive.bin', Buffer.from(hardLinks.archives[format], 'base64'));
      const command = createSevenZipCommand();
      const result = await run(command, ['x', '-y', '-oout', 'archive.bin'], fs, { cwd: '/work' });
      assert.equal(result.exitCode, 0, result.stderr);
      const first = await statFusePath(fs, '/work/out/a.txt');
      const second = await statFusePath(fs, '/work/out/link.txt');
      assert.equal(first.ino, second.ino);
      assert.equal(first.nlink, BigInt(hardLinks.nlink));
      assert.equal(second.nlink, BigInt(hardLinks.nlink));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/out/link.txt')), hardLinks.content);
      assert.equal(await readlinkFusePath(fs, '/work/out/symbolic.txt'), 'a.txt');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/out/ordinary.txt')), 'ordinary file\n');
      await writeFuseFile(fs, '/work/out/link.txt', new TextEncoder().encode('changed through link'));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/out/a.txt')), 'changed through link');
      assert.equal((await run(command, ['t', 'archive.bin'], fs, { cwd: '/work' })).exitCode, 0);
    } finally { await fs.destroy(); }
  });

  test(`${format} hard-link refusal leaves the source intact and the command reusable`, async () => {
    const fs = createMemoryFuseFileSystem();
    const link = fs.link!;
    try {
      await writeFuseFile(fs, '/archive.bin', Buffer.from(hardLinks.archives[format], 'base64'));
      fs.link = () => { throw new FsError('EROFS'); };
      const command = createSevenZipCommand();
      const result = await run(command, ['x', '-y', '-oout', 'archive.bin'], fs);
      assert.equal(result.exitCode, 2);
      assert.ok(result.stderr.includes('Cannot create hard link'), result.stderr);
      assert.ok(result.stderr.includes('errno=69'), result.stderr);
      assert.equal((await statFusePath(fs, '/out/a.txt')).nlink, 1n);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out/a.txt')), hardLinks.content);
      await assert.rejects(statFusePath(fs, '/out/link.txt'), { code: 'ENOENT' });
      fs.link = link;
      assert.equal((await run(command, ['x', '-y', '-oretry', 'archive.bin'], fs)).exitCode, 0);
      assert.equal((await statFusePath(fs, '/retry/link.txt')).nlink, 2n);
    } finally { await fs.destroy(); }
  });
}

async function run(command: CommandDefinition, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000), ...overrides });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

test('upstream 7-Zip compresses, lists, tests and extracts 7z and ZIP archives in SafeFS', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = new TextEncoder().encode('Real upstream compressed archive.\n'.repeat(256));
    await writeFuseFile(fs, '/message.txt', input);
    for (const format of ['7z', 'zip']) {
      const archive = `/archive.${format}`;
      const created = await run(createSevenZipCommand(), ['a', '-mx=1', archive, '/message.txt'], fs);
      assert.equal(created.exitCode, 0, created.stderr + created.stdout);
      const bytes = await readFuseFile(fs, archive);
      assert.ok(bytes.length < input.length / 2, 'archive must actually compress its payload');
      assert.deepEqual([...bytes.slice(0, format === '7z' ? 6 : 4)], format === '7z' ? [55, 122, 188, 175, 39, 28] : [80, 75, 3, 4]);
      const listing = await run(createSevenZipCommand(), ['l', archive], fs);
      assert.equal(listing.exitCode, 0, listing.stderr);
      assert.ok(listing.stdout.toString().includes('message.txt'));
      assert.equal((await run(createSevenZipCommand(), ['t', archive], fs)).exitCode, 0);
      const extracted = await run(createSevenZipCommand(), ['x', '-y', `-o/out-${format}`, archive], fs);
      assert.equal(extracted.exitCode, 0, extracted.stderr);
      assert.deepEqual(await readFuseFile(fs, `/out-${format}/message.txt`), input);
      const piped = await run(createSevenZipCommand(), ['x', '-so', archive, 'message.txt'], fs);
      assert.equal(piped.exitCode, 0, piped.stderr);
      assert.deepEqual(piped.stdout, Buffer.from(input));
    }
  } finally { await fs.destroy(); }
});

test('7z alias shares the engine and plugin registration preserves replacement policy', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const commands = createSevenZipCommands();
    assert.deepEqual(commands.map(command => command.name), ['7zz', '7z']);
    const help = await run(commands[1]!, ['-h'], fs);
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.toString().includes('7-Zip'));
    for (const replace of [false, true]) {
      const registrations: unknown[] = [];
      const plugin = sevenZipCommands({ replace });
      await plugin.setup({ commands: { register(command, options) { registrations.push([command.name, options]); } } } as Parameters<typeof plugin.setup>[0]);
      assert.deepEqual(registrations, [['7zz', { replace }], ['7z', { replace }]]);
    }
  } finally { await fs.destroy(); }
});

test('malformed archives return upstream failure and leave the engine reusable', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/invalid.7z', new TextEncoder().encode('not an archive'));
    assert.notEqual((await run(createSevenZipCommand(), ['t', '/invalid.7z'], fs)).exitCode, 0);
    assert.equal((await run(createSevenZipCommand(), ['-h'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('encrypted archives use secure runtime entropy without a SafeFS random device', async () => {
  const fs = createMemoryFuseFileSystem();
  const lookups: string[] = [];
  const observed = new Proxy(fs, { get(target, key) {
    if (key === 'lookup') return (...args: Parameters<typeof fs.lookup>) => {
      lookups.push(new TextDecoder().decode(args[1]));
      return target.lookup(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    const input = new TextEncoder().encode('encrypted content');
    await writeFuseFile(fs, '/secret.txt', input);
    const created = await run(createSevenZipCommand(), ['a', '-mx=1', '-psecret', '-mhe=on', '/encrypted.7z', '/secret.txt'], observed);
    assert.equal(created.exitCode, 0, created.stderr);
    assert.ok(!lookups.includes('dev'), 'entropy must not fall back to a caller-controlled or missing /dev/urandom');
    const extracted = await run(createSevenZipCommand(), ['x', '-psecret', '-so', '/encrypted.7z', 'secret.txt'], fs);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.deepEqual(extracted.stdout, Buffer.from(input));
    assert.notEqual((await run(createSevenZipCommand(), ['t', '-pwrong', '/encrypted.7z'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('input, output and archive-write budgets fail without affecting subsequent invocations', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.txt', new TextEncoder().encode('budgeted input'.repeat(100)));
    for (const [limits, args, diagnostic] of [
      [{ maxInputBytes: 8 }, ['a', '-mx=1', '/input-limited.7z', '/input.txt'], 'input limit exceeded'],
      [{ maxOutputBytes: 8 }, ['-h'], 'output limit exceeded'],
      [{ maxFileBytes: 8 }, ['a', '-mx=1', '/write-limited.7z', '/input.txt'], 'file'],
      [{ maxOperations: 1 }, ['a', '-mx=1', '/operations-limited.7z', '/input.txt'], 'operation limit exceeded'],
    ] as const) {
      const result = await run(createSevenZipCommand({ limits }), [...args], fs);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
    }
    assert.equal((await run(createSevenZipCommand(), ['-h'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('cancellation preserves the caller reason before execution and after the worker starts', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const reason = new Error('cancel seven zip');
    await assert.rejects(run(createSevenZipCommand(), ['-h'], fs, { signal: AbortSignal.abort(reason) }), error => error === reason);
    await writeFuseFile(fs, '/large.txt', new TextEncoder().encode('compression cancellation '.repeat(65536)));
    const controller = new AbortController();
    await assert.rejects(run(createSevenZipCommand(), ['a', '-mx=1', '/cancelled.7z', '/large.txt'], fs, {
      signal: controller.signal,
      stdout: { async write() { controller.abort(reason); } },
    }), error => error === reason);
    assert.equal((await run(createSevenZipCommand(), ['-h'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('CPU-heavy work observes the deadline and releases its shell memory reservation', async () => {
  const fs = createMemoryFuseFileSystem();
  const reserved: number[] = [];
  let released = 0;
  try {
    const result = await run(createSevenZipCommand({ limits: { timeoutMs: 200 } }), ['b', '-md=18'], fs, {
      memoryBudget: { reserve(bytes) { reserved.push(bytes); return () => { released++; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes('deadline exceeded'), result.stderr);
    assert.deepEqual(reserved, [256 * 1024 * 1024 + 2 * 65536]);
    assert.equal(released, 1);
    assert.equal((await run(createSevenZipCommand(), ['-h'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});
