import { expect, it, vi } from 'vitest';
import { createImageMagickShims, imageMagickGrammarRevision, imageMagickReference } from './index.js';

it('protects the public ImageMagick build and executable identities at runtime', async () => {
  const original = structuredClone(imageMagickReference);
  const run = vi.fn(async () => ({ exitCode: 7 }));
  const binding = { build: original.id, grammarRevision: imageMagickGrammarRevision,
    argv: 'bytes' as const, lateAccess: 'complete' as const, effects: 'live' as const, run };
  const shims = createImageMagickShims(binding);
  expect(Reflect.set(imageMagickReference, 'id', 'replaced')).toBe(false);
  expect(Reflect.set(imageMagickReference, 'executables', {})).toBe(false);
  for (const [name, entry] of Object.entries(imageMagickReference.executables)) {
    expect(Reflect.set(imageMagickReference.executables, name, {})).toBe(false);
    for (const key of ['path', 'sha256', 'kind']) {
      expect(Reflect.set(entry, key, 'replaced')).toBe(false);
      expect(Reflect.deleteProperty(entry, key)).toBe(false);
    }
  }
  expect(() => createImageMagickShims({ ...binding, build: 'replaced' })).toThrow('build or grammar drift');
  expect(run).not.toHaveBeenCalled();
  const argv = [new TextEncoder().encode('-version')];
  const context = {};
  for (const tool of ['magick', 'identify'] as const) {
    expect(await shims[tool](argv, context)).toEqual({ exitCode: 7 });
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({
      tool, executable: original.executables[tool], argv, context
    }));
  }
  expect(run).toHaveBeenCalledTimes(2);
  expect(imageMagickReference).toEqual(original);
});
