import { expect, it, vi } from 'vitest';
import { MediaBudgetTracker, wavAst, type MediaProbeSourceStream, type MediaProbeText } from '@poe-code/mp4-ast';
import { encodeWav } from '@poe-code/audio-ast';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, formatFfprobeResult, formatFfprobeSourceChunks } from './media.js';

const base = wavAst().probe(encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] }), {
  showPackets: true, showFrames: true
});
const options = {
  printFormat: 'json', showStreams: false, showFormat: false, showPackets: false,
  showFrames: false, showChapters: false, showPrograms: false
};

async function collect(source: Parameters<typeof formatFfprobeSourceChunks>[0],
  opts: Parameters<typeof formatFfprobeSourceChunks>[1], signal?: AbortSignal, budget?: MediaBudgetTracker) {
  let output = '';
  for await (const part of formatFfprobeSourceChunks(source, opts, undefined, signal, undefined, budget)) output += part;
  return JSON.parse(output);
}

for (const representation of ['scalar', 'sync', 'async']) {
  for (const section of ['stream=index', 'packet=stream_index', 'frame=stream_index', 'stream=index:packet=stream_index:frame=stream_index']) {
    it.each([
      ['m:language', true], ['m:LANGUAGE:eng', true], ['a:m:language:eng', true],
      ['m:language:en', false], ['m:language:english', false], ['m:language:fra', false],
      ['m:missing', false]
    ] as const)(`selects ${section} using ${representation} metadata and %s`, async (selectStreams, selected) => {
      let reads = 0, enumerations = 0;
      const language = representation === 'scalar' ? 'eng' : {
        kind: 'text' as const,
        chunks() {
          reads++;
          return representation === 'sync' ? (function* () { yield 'en'; yield 'g'; })()
            : (async function* () { yield 'en'; yield 'g'; })();
        }
      };
      const streams = (async function* () {
        enumerations++;
        yield { ...base.streams[0]!, tags: { language } };
      })();
      const opts = { ...options, selectStreams, showEntries: section };
      const result = await collect({ ...base, streams }, opts);
      const scalar = { ...base, streams: [{ ...base.streams[0]!, tags: { language: 'eng' } }] };
      expect(result).toEqual(JSON.parse(formatFfprobeResult(scalar, opts)));
      const rows = result.streams ?? result.packets ?? result.frames ?? result.packets_and_frames;
      expect(rows.length).toBe(selected ? 1 : 0);
      expect(enumerations).toBe(1);
      if (selectStreams === 'm:language' || selectStreams === 'm:missing') expect(reads).toBe(0);
      else if (representation !== 'scalar') expect(reads).toBe(1);
    });
  }
}

it.each([
  [[], '', true], [['', ''], '', true], [['en', '', 'g', ''], 'eng', true],
  [['en'], 'eng', false], [['eng', 'x'], 'eng', false],
  [['a:', 'b'], 'a:b', true], [['\ud83d', '\ude00'], '😀', true]
] as const)('compares chunk boundaries and lengths %#', async (parts, expected, selected) => {
  const language: MediaProbeText = { kind: 'text', *chunks() { yield* parts; } };
  const result = await collect({ ...base, streams: [{ ...base.streams[0]!, tags: { language } }] }, {
    ...options, selectStreams: `m:language:${expected}`, showEntries: 'stream=index'
  });
  expect(result.streams).toEqual(selected ? [{ index: 0 }] : []);
});

it('replays selected text for tag output after comparing it', async () => {
  const language: MediaProbeText = { kind: 'text', async *chunks() { yield 'en'; yield 'g'; } };
  const result = await collect({ ...base, streams: [{ ...base.streams[0]!, tags: { language } }] }, {
    ...options, selectStreams: 'm:language:eng', showEntries: 'stream=index:stream_tags=language'
  });
  expect(result.streams).toEqual([{ index: 0, tags: { language: 'eng' } }]);
});

for (const mode of ['mismatch', 'read', 'abort', 'cpu', 'empty-cpu', 'success']) {
  it(`retires retained metadata once on ${mode} and preserves the primary failure`, async () => {
    let reads = 0, closed = 0, streamsClosed = 0, inText = false;
    const controller = new AbortController();
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
    const check = vi.spyOn(budget, 'checkCpu').mockImplementation(() => {
      if (inText && (mode === 'cpu' || mode === 'empty-cpu')) throw new Error('cpu failed');
    });
    const language: MediaProbeText = {
      kind: 'text', chunks() {
        return { [Symbol.asyncIterator]() { return {
          async next() {
            reads++;
            inText = true;
            if (mode === 'read') throw new Error('read failed');
            if (mode === 'abort') controller.abort(new Error('abort failed'));
            if (mode === 'success') return reads === 1 ? { done: false, value: 'eng' } : { done: true, value: undefined };
            if (reads > 1) throw new Error('read past boundary');
            return { done: false, value: mode === 'empty-cpu' ? '' : 'x'.repeat(65536) };
          },
          async return() {
            closed++;
            if (mode !== 'mismatch') throw new Error('cleanup failed');
            return { done: true, value: undefined };
          }
        }; } };
      }
    };
    const streams = (async function* (): AsyncGenerator<MediaProbeSourceStream> {
      try { yield { ...base.streams[0]!, tags: { language } }; }
      finally { streamsClosed++; }
    })();
    const result = collect({ ...base, streams }, {
      ...options, selectStreams: 'm:language:eng', showEntries: 'stream=index'
    }, controller.signal, budget);
    try {
      if (mode === 'mismatch' || mode === 'success') {
        expect((await result).streams).toEqual(mode === 'success' ? [{ index: 0 }] : []);
      } else await expect(result).rejects.toThrow(`${mode === 'empty-cpu' ? 'cpu' : mode} failed`);
      expect(reads).toBe(mode === 'success' ? 2 : 1);
      expect(closed).toBe(mode === 'success' ? 0 : 1);
      expect(streamsClosed).toBe(1);
      expect(budget.getStats().peakMemoryBytes).toBe(0);
    } finally { check.mockRestore(); }
  });
}

it('uses retained metadata before applying a selected packet interval', async () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input.wav', bytes);
  const language: MediaProbeText = { kind: 'text', async *chunks() { yield 'en'; yield 'g'; } };
  let output = '', diagnostic = '', enumerations = 0;
  const plugin = {
    ...wavAst(), async probeRecords() {
      return {
        ...base,
        streams: (async function* () {
          enumerations++;
          yield { ...base.streams[0]!, tags: { language: 'fra' } };
          yield { ...base.streams[0]!, index: 1, tags: { language } };
        })(),
        packets: [base.packets![0]!, { ...base.packets![0]!, stream_index: 1 }]
      };
    }
  };
  const result = await createFfprobeCommand({ asts: [plugin] }).execute({
    command: 'ffprobe', ...createCommandArguments([
      '-v', 'error', '-select_streams', 'm:language:eng', '-read_intervals', '%+#1',
      '-show_entries', 'stream=index,nb_read_packets:packet=stream_index', '-of', 'json', '/input.wav'
    ]),
    cwd: '/', env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(enumerations).toBe(1);
  expect(JSON.parse(output)).toMatchObject({
    streams: [{ index: 1, nb_read_packets: '1' }], packets: [{ stream_index: 1 }]
  });
});
