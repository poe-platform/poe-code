import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createMediaCommand } from './plugin.js';
import { imageMagickReference, imageMagickGrammarRevision } from 'safe-bash-media-engine';

const bytes = (value: string) => new TextEncoder().encode(value);

it.each(['list', 'script'])('streams large %s discovery on the exact caller filesystem', async kind => {
  const volume = createMemoryFuseFileSystem();
  const fs = volume;
  const signal = new AbortController().signal;
  await mkdirFusePath(volume, '/work');
  await writeFuseFile(volume, '/work/input', new Uint8Array());
  const write = vi.spyOn(fs, 'write');
  let maximum = 0;
  const chunk = new Uint8Array(65536).fill(32);
  if (kind === 'script') { chunk[0] = 35; chunk[chunk.length - 1] = 10; }
  const read = vi.spyOn(fs, 'read').mockImplementation(async (_ino, _fh, offset, length, options) => {
    expect(options?.signal?.aborted).toBe(false);
    expect(length).toBe(65536);
    maximum = Math.max(maximum, length);
    // Eight MiB of generated input, one reusable chunk, no in-memory file.
    if (offset < 128n * 65536n) return chunk;
    if (offset === 128n * 65536n) return bytes(kind === 'script' ? 'large.png -write out.png' : 'large.png');
    return new Uint8Array();
  });
  const openSnapshot = vi.spyOn(fs, 'openSnapshot');
  const release = vi.spyOn(fs, 'release');
  const execute = vi.fn(async (request) => {
    // A slow remote consumer still receives the original authority/descriptors.
    await new Promise(resolve => setTimeout(resolve, 1));
    expect(request.fs).toBe(fs);
    expect(request.signal).toBe(signal);
    expect(request.stdin).toBe(context.stdin);
    expect(request.stdout).toBe(context.stdout);
    expect(request.discovery.resources.some((resource: { path?: Uint8Array }) =>
      resource.path && new TextDecoder().decode(resource.path) === 'large.png')).toBe(true);
    return { exitCode: 0 };
  });
  const context: CommandContext = {
    command: 'magick', args: kind === 'script' ? ['-script', 'input'] : ['@input', 'out.png'],
    cwd: '/work', env: {}, fs, signal, stdin: toByteSource(''),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  expect(await createMediaCommand({ engine: { execute } }, 'magick').execute(context)).toEqual({ exitCode: 0 });
  expect(execute).toHaveBeenCalledOnce();
  expect(openSnapshot).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalled();
  expect(maximum).toBe(65536);
  expect(release).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
});

it.each(['abort', 'error', 'nul'])('closes discovery streams on %s and preserves remote authority', async failure => {
  const volume = createMemoryFuseFileSystem();
  const fs = volume;
  const controller = new AbortController();
  await writeFuseFile(volume, '/input', new Uint8Array());
  const release = vi.spyOn(fs, 'release');
  vi.spyOn(fs, 'read').mockImplementation(async (_ino, _fh, offset) => {
    if (offset === 0n) return bytes(failure === 'nul' ? 'image.png\0' : 'image.png ');
    if (failure === 'abort') controller.abort(Error('cancelled'));
    throw Error('read failure');
  });
  const execute = vi.fn(async request => {
    expect(request.fs).toBe(fs);
    expect(request.signal).toBe(controller.signal);
    expect(release).toHaveBeenCalledOnce();
    return { exitCode: controller.signal.aborted ? 130 : 0 };
  });
  const context: CommandContext = { command: 'magick', args: ['@input', 'out.png'], cwd: '/', env: {}, fs,
    signal: controller.signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} } };
  await createMediaCommand({ engine: { execute } }, 'magick').execute(context);
  expect(execute).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

it('does not read a large media payload during discovery', async () => {
  const volume = createMemoryFuseFileSystem();
  const fs = volume;
  await writeFuseFile(volume, '/large.png', new Uint8Array());
  const getattr = fs.getattr.bind(fs);
  vi.spyOn(fs, 'getattr').mockImplementation(async (...args) => {
    const attr = await getattr(...args);
    return attr.type === 'file' ? { ...attr, size: 2n ** 40n } : attr;
  });
  const read = vi.spyOn(fs, 'read');
  const openSnapshot = vi.spyOn(fs, 'openSnapshot');
  const context: CommandContext = { command: 'magick', args: ['large.png', 'out.png'], cwd: '/', env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} } };
  await createMediaCommand({ engine: { async execute(request) {
    expect(request.fs).toBe(fs);
    expect(request.args).toEqual(context.args.map(bytes));
    return { exitCode: 0 };
  } } }, 'magick').execute(context);
  expect(read).not.toHaveBeenCalled();
  expect(openSnapshot).not.toHaveBeenCalled();
});

it.each(['getter', 'read'])('preserves native diagnostics, status and partial effects after an advisory %s failure', async failure => {
  const fs = createMemoryFuseFileSystem();
  const stdout = vi.fn(async (_chunk: Uint8Array) => {});
  const stderr = vi.fn(async (_chunk: Uint8Array) => {});
  const context: CommandContext = { command: 'magick-script', args: ['script.mgk'], cwd: '/', env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(''), stdout: { write: stdout }, stderr: { write: stderr } };
  const run = vi.fn(async (request) => {
    expect(request.context).toBe(context);
    expect(request.argv).toEqual([bytes('script.mgk')]);
    await request.context.stdout.write(bytes('native output\n'));
    await request.context.stderr.write(bytes('native diagnostic\n'));
    await writeFuseFile(request.context.fs, '/partial.ppm', bytes('partial image'));
    return { exitCode: 17 };
  });
  const command = createMediaCommand({ imageMagick: {
    build: imageMagickReference.id, grammarRevision: imageMagickGrammarRevision,
    argv: 'bytes', lateAccess: 'complete', effects: 'live', run,
    discoveryContext: () => failure === 'getter' ? {
      get readStream(): never { throw Error('advisory getter failed'); },
    } : {
      async read() { throw Error('advisory read failed'); },
    },
  } }, 'magick-script');
  await expect(command.execute(context)).resolves.toEqual({ exitCode: 17 });
  expect(run).toHaveBeenCalledOnce();
  expect(stdout).toHaveBeenCalledExactlyOnceWith(bytes('native output\n'));
  expect(stderr).toHaveBeenCalledExactlyOnceWith(bytes('native diagnostic\n'));
  expect(await readFuseFile(fs, '/partial.ppm')).toEqual(bytes('partial image'));
});
