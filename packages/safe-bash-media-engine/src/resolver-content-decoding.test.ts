import { afterEach, expect, it, vi } from 'vitest';
import * as bytes from './bytes.js';
import { DependencyResolver } from './resolver.js';
import type { AccessGraph } from './resolution-types.js';

const b = (value: string) => new TextEncoder().encode(value);
afterEach(() => vi.restoreAllMocks());

it.each(['concat', 'concatf'] as const)('converts %s playlists once while preserving the complete graph', async grammar => {
  const decode = vi.spyOn(bytes, 'byteText');
  for (const separator of ['\n', '\r\n']) {
    for (const count of [8, 512]) {
      const names = Array.from({ length: count }, (_, index) => `part ${index % 5}雪.wav`);
      const header = grammar === 'concat' ? 'ffconcat version 1.0' + separator : '';
      const lines = names.map(name => grammar === 'concat' ? `file '${name}'` : `'${name}'`);
      const entries = lines.map(line => line + separator + (grammar === 'concat' ? 'duration 0.5' + separator : ''));
      const content = b(header + entries.join(''));
      for (const nodes of [1, 3, count + 2]) {
        const resolver = new DependencyResolver({ cwd: b('/songs'), budgets: { nodes, bytes: 262144, depth: 4 } });
        const root = await resolver.add({ value: b('lists/mix.txt'), access: 'read', grammar });
        const expected: AccessGraph = { nodes: [root], edges: [], issues: [], status: 'live' };
        let offset = b(header).length;
        for (let index = 0; index < Math.min(count, nodes - 1); index++) {
          const id = index + 1;
          const value = b(names[index]);
          const location = b((grammar === 'concat' ? '/songs/lists/' : '/songs/') + names[index]);
          expected.nodes.push({
            id, parent: 0, value, original: value, access: 'read', kind: 'path',
            base: grammar === 'concat' ? { kind: 'resource', value: b('/songs/lists/mix.txt') } : { kind: 'directory', value: b('/songs') },
            ...(grammar === 'concatf' ? { literal: false } : {}),
            span: { start: offset - (grammar === 'concatf' && index > 0 && separator === '\r\n' ? 1 : 0), end: offset + b(lines[index]).length },
            stage: 'runtime', location, readerLocation: location, trace: [], live: true, upload: false,
            timing: { order: id, stage: 'runtime', certainty: 'predicted' },
          });
          expected.edges.push({ from: 0, to: id, kind: 'depends-on' });
          if (index > 0) expected.edges.push({ from: id - 1, to: id, kind: 'before' });
          offset += b(entries[index]).length;
        }
        if (nodes <= count) {
          expected.status = 'incomplete';
          expected.issues = [{ node: 0, reason: 'budget', detail: 'Content expansion exceeds explicit budget' }];
        }
        decode.mockClear();
        await resolver.content(root.id, { content });
        expect(resolver.graph()).toEqual(expected);
        expect.soft(decode.mock.calls.filter(([value]) => value.length === content.length)).toHaveLength(1);
      }
    }
  }
});

it('stops concatf conversion at NUL without changing its graph', async () => {
  const decode = vi.spyOn(bytes, 'byteText');
  const prefix = "'part 雪.wav'\r\n'part 雪.wav'\r\n";
  const graphs: AccessGraph[] = [];
  for (const input of [prefix, prefix + '\0ignored.wav\r\n']) {
    const resolver = new DependencyResolver({ cwd: b('/songs'), budgets: { nodes: 8, bytes: 262144, depth: 4 } });
    const root = await resolver.add({ value: b('lists/mix.txt'), access: 'read', grammar: 'concatf' });
    decode.mockClear();
    await resolver.content(root.id, { content: b(input) });
    graphs.push(resolver.graph());
    expect.soft(decode.mock.calls.filter(([value]) => value.length >= b(prefix).length).map(([value]) => value.length)).toEqual([b(prefix).length]);
  }
  expect(graphs[0]).toEqual(graphs[1]);
  expect(graphs[0].nodes.map(node => node.original)).toEqual([b('lists/mix.txt'), b('part 雪.wav'), b('part 雪.wav')]);
});

it.each([262144, 1024])('does not convert text content with a %i-byte budget', async limit => {
  const decode = vi.spyOn(bytes, 'byteText');
  const resolver = new DependencyResolver({ cwd: b('/songs'), budgets: { nodes: 3, bytes: limit, depth: 4 } });
  const root = await resolver.add({ value: b('caption.txt'), access: 'read', grammar: 'text' });
  const content = b('雪'.repeat(32768));
  decode.mockClear();
  await resolver.content(root.id, { content });
  expect(resolver.graph()).toEqual({
    nodes: [root], edges: [], status: limit < content.length ? 'incomplete' : 'live',
    issues: limit < content.length ? [{ node: 0, reason: 'budget', detail: 'Content/location exceeds byte budget' }] : [],
  });
  expect.soft(decode.mock.calls.filter(([value]) => value.length === content.length)).toHaveLength(0);
});
