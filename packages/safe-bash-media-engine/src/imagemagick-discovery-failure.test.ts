import { afterEach, expect, it, vi } from 'vitest';
import { createImageMagickShims, discoverImageMagick } from './imagemagick.js';
import { imageMagickGrammarRevision, imageMagickReference } from './imagemagick.generated.js';
import * as operand from './imagemagick-operand.js';

const bytes = (value: string) => new TextEncoder().encode(value);
const binding = { build: imageMagickReference.id, grammarRevision: imageMagickGrammarRevision,
  argv: 'bytes' as const, lateAccess: 'complete' as const, effects: 'live' as const };

afterEach(() => vi.restoreAllMocks());

it.each(['getter', 'read'])('retains script discovery when the advisory %s fails', async failure => {
  const discovery = await discoverImageMagick('magick-script', [bytes('script.mgk')], {
    get readStream() {
      if (failure === 'getter') throw Error('advisory getter failed');
      return undefined;
    },
    async read() { throw Error('advisory read failed'); },
  });
  expect(discovery.resources).toContainEqual(expect.objectContaining({ path: bytes('script.mgk'), role: 'script', access: 'read' }));
  expect(discovery.deferred.length).toBeGreaterThan(0);
});

it('defers failed prediction to native execution without changing argv or context', async () => {
  vi.spyOn(operand, 'parseImageMagickOperand').mockRejectedValueOnce(Error('prediction unavailable'));
  const argv = [new Uint8Array([255]), bytes('out.ppm')];
  const context = { signal: new AbortController().signal };
  const run = vi.fn(async request => {
    expect(request.context).toBe(context);
    expect(request.argv).toEqual(argv);
    expect(request.discovery).toMatchObject({ tool: 'magick', command: 'magick',
      grammarRevision: imageMagickGrammarRevision, tokens: [], resources: [],
      deferred: [{ index: -1, source: 'argv', reason: 'native-access' }] });
    request.discovery.argv[0][0] = 0;
    expect(request.argv[0][0]).toBe(255);
    return { exitCode: 17 };
  });
  await expect(createImageMagickShims({ ...binding, run }).magick(argv, context)).resolves.toEqual({ exitCode: 17 });
  expect(run).toHaveBeenCalledOnce();
});

it('preserves native rejection after prediction fails without retrying', async () => {
  vi.spyOn(operand, 'parseImageMagickOperand').mockRejectedValueOnce(Error('prediction unavailable'));
  const error = Error('remote authorization failed');
  const run = vi.fn(async () => { throw error; });
  await expect(createImageMagickShims({ ...binding, run }).magick([bytes('in.ppm'), bytes('out.ppm')], {})).rejects.toBe(error);
  expect(run).toHaveBeenCalledOnce();
});
