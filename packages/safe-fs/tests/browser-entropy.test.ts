import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { beforeAll, describe, expect, it, vi } from 'vitest';

let bundle: string;
beforeAll(async () => {
  const output = await build({
    entryPoints: [fileURLToPath(new URL('../src/core.ts', import.meta.url))],
    bundle: true, platform: 'browser', conditions: ['browser'], format: 'iife',
    globalName: 'core', target: 'es2022', write: false, logLevel: 'silent',
  });
  bundle = output.outputFiles[0]!.text;
});

async function copyUp(crypto: unknown): Promise<void> {
  const context = createContext({ crypto, Uint8Array, TextEncoder, TextDecoder, AbortController });
  runInContext(bundle, context);
  const result = await runInContext(`(async () => {
    const upper = core.createMemoryFuseFileSystem(), lower = core.createMemoryFuseFileSystem();
    const overlay = core.createOverlayFuseFileSystem({ upper, lower });
    try {
      await core.writeFuseFile(lower, '/file', new Uint8Array([1]));
      await core.mkdirFusePath(lower, '/.virtual-bash-overlay-collision');
      await core.writeFuseFile(overlay, '/file', new Uint8Array([2]));
      return {
        upper: Array.from(await core.readFuseFile(upper, '/file')),
        lower: Array.from(await core.readFuseFile(lower, '/file')),
        names: (await core.readFuseDirectory(upper, '/')).map(entry => new TextDecoder().decode(entry.name)),
      };
    } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
  })()`, context);
  expect(result).toEqual({ upper: [2], lower: [1], names: ['file'] });
}

describe('browser anonymous copy-up', () => {
  it.each([undefined, {}])('copies bytes without an entropy provider: %s', async crypto => {
    await copyUp(crypto);
  });
  it('does not allocate random staging names', async () => {
    const randomUUID = vi.fn();
    await copyUp({ randomUUID });
    expect(randomUUID).not.toHaveBeenCalled();
  });
  it('preserves preexisting staging-like names without generating random bytes', async () => {
    const getRandomValues = vi.fn();
    await copyUp({ getRandomValues });
    expect(getRandomValues).not.toHaveBeenCalled();
  });
  it('does not invoke a failing entropy provider', async () => {
    const randomUUID = vi.fn(() => { throw new Error('entropy unavailable'); });
    await copyUp({ randomUUID });
    expect(randomUUID).not.toHaveBeenCalled();
  });
});
