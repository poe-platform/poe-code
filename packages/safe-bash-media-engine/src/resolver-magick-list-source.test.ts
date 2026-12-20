import { afterEach, expect, it, vi } from 'vitest';
import * as bytes from './bytes.js';
import { parseDependencyContent } from './dependency-grammars.js';
import { DependencyResolver } from './resolver.js';

const b = (value: string) => new TextEncoder().encode(value);
const cwd = b('/images');
const names = Array.from({ length: 256 }, (_, index) => `part ${index % 5}雪.png`);
const content = b(names.map(name => `"${name}"\n`).join(''));
afterEach(() => vi.restoreAllMocks());

it.each([16, 128])('converts a %i-character list location once, including limited expansions', async length => {
  const location = b('/images/' + 'x'.repeat(length) + '.txt');
  const source = bytes.byteText(location);
  const decode = vi.spyOn(bytes, 'byteText');
  for (const nodes of [2, 256]) {
    decode.mockClear();
    const parsed = await parseDependencyContent('magick-list', content, location, cwd, { nodes, depth: 4 }, undefined, undefined, { directory: async () => false });
    expect(parsed.references.map(reference => [reference.value, reference.source, reference.index, reference.base])).toEqual(
      names.slice(0, nodes).map(name => [b(name), source, 0, { kind: 'directory', value: cwd }]),
    );
    expect(parsed.budget).toBe(nodes < names.length);
    expect.soft(decode.mock.calls.filter(([value]) => value === location)).toHaveLength(1);
  }
});

it('converts only emitted list labels and does not cache across observations', async () => {
  const location = b('/images/雪.txt');
  const source = bytes.byteText(location);
  const decode = vi.spyOn(bytes, 'byteText');
  for (const directories of [true, false, false]) {
    decode.mockClear();
    const parsed = await parseDependencyContent('magick-list', b('directory "part 0雪.png"'), location, cwd, { nodes: 3, depth: 4 }, undefined, undefined, {
      directory: async path => directories || new TextDecoder().decode(path) === '/images/directory',
    });
    expect(parsed.references.map(reference => [reference.value, reference.source])).toEqual(directories ? [] : [[b('part 0雪.png'), source]]);
    expect.soft(decode.mock.calls.filter(([value]) => value === location)).toHaveLength(directories ? 0 : 1);
    if (directories) expect(parsed.issues).toContain('Native filename-list fallback requires the original runtime operand');
  }
});

it.each([2, 256])('charges source metadata for every occurrence with room for %i entries', async count => {
  const name = 'x'.repeat(128) + '.txt';
  const source = '/images/' + name;
  // Root operand/base, observed content/location, then each value/path/base/source.
  const budget = b(name).length + cwd.length + content.length + b(source).length
    + count * (2 * b(names[0]).length + cwd.length + b(source).length);
  const resolver = new DependencyResolver({ cwd, budgets: { nodes: 257, bytes: budget, depth: 4 }, directory: async () => false });
  const root = await resolver.add({ value: b(name), access: 'read', grammar: 'magick-list' });
  const children = await resolver.content(root.id, { content });
  expect(children.map(node => [node.original, node.source, node.location, node.index])).toEqual(
    names.slice(0, count).map(name => [b(name), source, b('/images/' + name), 0]),
  );
  const graph = resolver.graph();
  expect(graph.nodes).toEqual([root, ...children]);
  expect(graph.edges).toEqual(children.flatMap((child, index) => [
    { from: root.id, to: child.id, kind: 'depends-on' },
    ...(index ? [{ from: children[index - 1].id, to: child.id, kind: 'before' }] : []),
  ]));
  expect(graph.status).toBe(count < names.length ? 'incomplete' : 'live');
  expect(graph.issues.filter(issue => issue.reason === 'budget')).toEqual(count < names.length
    ? [{ node: root.id, reason: 'budget', detail: 'Reference admission exceeded nodes/bytes budget' }] : []);
});
