import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs';
import { defaultStorageCacheBytes } from '@poe-code/safe-fs/storage';
import { stageRetainedOutput } from './retained-output.js';

const shared = vi.hoisted(() => ({ pages: undefined as number | undefined }));
vi.mock('@poe-code/safe-fs/storage', async importOriginal => {
  const storage = await importOriginal<typeof import('@poe-code/safe-fs/storage')>();
  return { ...storage, PagedStorage: class extends storage.PagedStorage {
    constructor(...[context, pages = shared.pages, cache]: ConstructorParameters<typeof storage.PagedStorage>) {
      super(context, pages, cache);
    }
  } };
});
afterEach(() => { shared.pages = undefined; vi.restoreAllMocks(); });

it.each([2, 4])('inherits a changed shared default of %s pages', async pages => {
  shared.pages = pages;
  const fs = createMemoryFuseFileSystem(), create = vi.spyOn(fs, 'createAnonymous');
  const input = new Uint8Array(16384 * 3);
  const staged = await stageRetainedOutput((async function* () { yield input; })(), {
    workingStorage: { fs, directory: '/' }
  }, Infinity);
  try { expect(create.mock.calls.length).toBe(pages === 2 ? 1 : 0); }
  finally { await staged.close(); }
});

for (const cacheBytes of [undefined, 16384, 32768]) {
  it(`stages bytes using the effective cache budget ${cacheBytes ?? 'inherited'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const create = vi.spyOn(fs, 'createAnonymous');
    const release = vi.spyOn(fs, 'release');
    const capacity = cacheBytes ?? defaultStorageCacheBytes;
    const workingStorage = { fs, directory: '/', ...(cacheBytes === undefined ? {} : { cacheBytes }) };
    // RetainedValues adds per-chunk links; leave room for them in the first run.
    const small = new Uint8Array(capacity / 2).fill(37);
    const large = new Uint8Array(capacity * 2).fill(91);
    for (const input of [small, large]) {
      create.mockClear(); release.mockClear();
      const staged = await stageRetainedOutput((async function* () { yield input; })(), { workingStorage }, Infinity);
      try {
        expect(create.mock.calls.length).toBe(input === small ? 0 : 1);
        let offset = 0;
        await staged.write({ async write(chunk) {
          expect(Buffer.from(chunk).equals(input.subarray(offset, offset + chunk.length))).toBe(true);
          offset += chunk.length;
        } });
        expect(offset).toBe(input.length);
      } finally { await staged.close(); }
      expect(release.mock.calls.length).toBe(create.mock.calls.length);
      expect(await readFuseDirectory(fs, '/')).toEqual([]);
    }
  });
}

it('releases spilled output when admission is cancelled', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const create = vi.spyOn(fs, 'createAnonymous'), release = vi.spyOn(fs, 'release');
  const source = (async function* () {
    yield new Uint8Array(16384 * 4);
    expect(create).toHaveBeenCalledOnce();
    controller.abort();
    yield new Uint8Array(1);
  })();
  await expect(stageRetainedOutput(source, { signal: controller.signal,
    workingStorage: { fs, directory: '/', cacheBytes: 16384 } }, Infinity)).rejects.toThrow();
  expect(release).toHaveBeenCalledOnce();
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

it.each([0, -16384, 1, 16385, NaN, Infinity])('rejects an invalid explicit cache budget %s', async cacheBytes => {
  const fs = createMemoryFuseFileSystem();
  const create = vi.spyOn(fs, 'createAnonymous');
  await expect(stageRetainedOutput((async function* () {})(), {
    workingStorage: { fs, directory: '/', cacheBytes }
  }, Infinity)).rejects.toMatchObject({ code: 'invalid-value' });
  expect(create).not.toHaveBeenCalled();
});
