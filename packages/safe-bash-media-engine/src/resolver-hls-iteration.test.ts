import { afterEach, expect, it, vi } from 'vitest';
import * as concat from './concat.js';
import { DependencyResolver } from './resolver.js';

const b = (value: string) => new TextEncoder().encode(value);
const manifestLines = concat.manifestLines;
afterEach(() => vi.restoreAllMocks());

it.each(['\n', '\r\n'])('stops HLS line iteration at the first excess reference with %j separators', async separator => {
  for (const segments of [8, 32, 128, 512]) {
    const names = Array.from({ length: segments }, (_, index) => `part-${index % 5}.ts`);
    const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:1', ...names.flatMap(name => ['#EXTINF:1,', name]), '#EXT-X-ENDLIST'];
    const content = b(lines.join(separator) + separator);
    for (const nodes of [1, 3, segments + 1, segments + 2]) {
      let yielded = 0;
      vi.spyOn(concat, 'manifestLines').mockImplementation(function* (input, delimiters) {
        for (const line of manifestLines(input, delimiters)) {
          yielded++;
          yield line;
        }
      });
      const resolver = new DependencyResolver({ cwd: b('/songs'), budgets: { nodes, bytes: 262144, depth: 4 } });
      const root = await resolver.add({ value: b('mix.m3u8'), access: 'read', grammar: 'hls' });
      const children = await resolver.content(root.id, { content });
      const exhausted = nodes <= segments;
      expect(children.map(node => node.original)).toEqual(names.slice(0, nodes - 1).map(b));
      expect(children.map(node => content.slice(node.span!.start, node.span!.end))).toEqual(names.slice(0, nodes - 1).map(b));
      expect(resolver.graph().status).toBe(exhausted ? 'incomplete' : 'live');
      expect(resolver.graph().issues).toEqual([{
        node: root.id,
        reason: exhausted ? 'budget' : 'live',
        detail: exhausted ? 'Content expansion exceeds explicit budget' : 'Playlist selection, protocol policy, byte ranges and reloads are native live accesses',
      }]);
      expect(yielded).toBe(exhausted ? 2 + nodes * 2 : lines.length);
    }
  }
});

it.each(['', '\n', 'not a header\nlater.ts\n'])('retains the missing HLS header diagnostic for %j', async input => {
  let yielded = 0;
  vi.spyOn(concat, 'manifestLines').mockImplementation(function* (value, delimiters) {
    for (const line of manifestLines(value, delimiters)) {
      yielded++;
      yield line;
    }
  });
  const resolver = new DependencyResolver({ cwd: b('/songs'), budgets: { nodes: 1, bytes: 262144, depth: 4 } });
  const root = await resolver.add({ value: b('mix.m3u8'), access: 'read', grammar: 'hls' });
  expect(await resolver.content(root.id, { content: b(input) })).toEqual([]);
  expect(resolver.graph()).toMatchObject({ status: 'incomplete', issues: [{ node: root.id, reason: 'syntax', detail: 'Missing HLS EXTM3U header' }] });
  expect(yielded).toBe(input ? 1 : 0);
});
