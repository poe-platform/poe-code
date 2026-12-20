import { expect, it } from 'vitest';
import { Volume } from 'memfs';
import { DependencyResolver } from './resolver.js';

const b = (value: string) => new TextEncoder().encode(value);
const s = (value: Uint8Array) => new TextDecoder().decode(value);

it.each([
  ['directory', []],
  ['directory red.ppm', ['red.ppm']],
  ['-read directory red.ppm', ['-read', 'directory', 'red.ppm']],
])('filters observed ImageMagick list directories: %s', async (content, expected) => {
  const volume = Volume.fromJSON({ '/work/red.ppm': 'image' });
  volume.mkdirSync('/work/directory');
  const probes: string[] = [];
  const resolver = new DependencyResolver({
    cwd: b('/work'), budgets: { nodes: 100, bytes: 100000, depth: 10, symlinks: 10 },
    accessible: async path => { try { return volume.statSync(s(path)).isFile(); } catch { return false; } },
    exists: async path => volume.existsSync(s(path)),
    directory: async path => {
      probes.push(s(path));
      try { return volume.statSync(s(path)).isDirectory(); } catch { return false; }
    },
  });
  const root = await resolver.add({ value: b('names.txt'), literal: true, access: 'read', grammar: 'magick-list' });
  const nodes = await resolver.content(root.id, { content: b(content) });
  expect(nodes.map(node => s(node.original))).toEqual(expected);
  expect(probes).toContain('/work/directory');
  expect(nodes.every(node => node.live && !node.upload)).toBe(true);
});

it.each(['unknown', 'failed'])('keeps observed list directory classification %s advisory', async mode => {
  const resolver = new DependencyResolver({
    cwd: b('/work'), budgets: { nodes: 100, bytes: 100000, depth: 10, symlinks: 10 },
    accessible: async () => false,
    directory: async () => { if (mode === 'failed') throw Error('unavailable'); return undefined; },
  });
  const root = await resolver.add({ value: b('names.txt'), literal: true, access: 'read', grammar: 'magick-list' });
  const nodes = await resolver.content(root.id, { content: b('directory red.ppm') });
  expect(nodes.map(node => s(node.original))).toEqual(['directory', 'red.ppm']);
  expect(resolver.graph().issues.some(issue => issue.detail.includes('directory filtering'))).toBe(true);
});

it('probes observed members against cwd without normalizing symlink-sensitive parents', async () => {
  const probes: string[] = [];
  const resolver = new DependencyResolver({
    cwd: b('/work'), budgets: { nodes: 100, bytes: 100000, depth: 10, symlinks: 10 },
    directory: async path => { probes.push(s(path)); return s(path) === '/work/link/../directory'; },
  });
  const root = await resolver.add({ value: b('lists/names.txt'), literal: true, access: 'read', grammar: 'magick-list' });
  const nodes = await resolver.content(root.id, { content: b('link/../directory red.ppm') });
  expect(nodes.map(node => s(node.original))).toEqual(['red.ppm']);
  expect(probes).toContain('/work/link/../directory');
});

it('keeps a real member whose spelling matches the internal list wrapper', async () => {
  const resolver = new DependencyResolver({
    cwd: b('/work'), budgets: { nodes: 100, bytes: 100000, depth: 10, symlinks: 10 },
    directory: async () => false,
  });
  const root = await resolver.add({ value: b('names.txt'), literal: true, access: 'read', grammar: 'magick-list' });
  const nodes = await resolver.content(root.id, { content: b('@__observed_list__') });
  expect(nodes).toMatchObject([{ original: b('@__observed_list__'), location: b('/work/@__observed_list__'), kind: 'path' }]);
});

it('defers an empty observed list fallback without inventing a wrapper filename', async () => {
  const resolver = new DependencyResolver({ cwd: b('/work'), budgets: { nodes: 100, bytes: 100000, depth: 10, symlinks: 10 } });
  const root = await resolver.add({ value: b('names.txt'), literal: true, access: 'read', grammar: 'magick-list' });
  expect(await resolver.content(root.id, { content: b('') })).toEqual([]);
  expect(resolver.graph().issues.some(issue => issue.reason === 'live' && issue.detail.includes('original runtime operand'))).toBe(true);
});

it.each([
  ['files', 3, 3],
  ['mixed', 3, 6],
  ['directories', 3, 256],
  ['files', 257, 256],
  ['mixed', 257, 256],
  ['directories', 257, 256],
  ['files', 1, 1],
] as const)('bounds directory probes for %s with %i nodes', async (mode, limit, expectedProbes) => {
  const names = Array.from({ length: 256 }, (_, index) =>
    mode === 'directories' || mode === 'mixed' && index % 2 === 0 ? `dir${index}` : `part ${index % 5}雪.png`);
  const probes: string[] = [];
  const resolver = new DependencyResolver({
    cwd: b('/images'), budgets: { nodes: limit, bytes: 262144, depth: 4 },
    directory: async path => { probes.push(s(path)); return s(path).startsWith('/images/dir'); },
  });
  const root = await resolver.add({ value: b('x'.repeat(128) + '.txt'), access: 'read', grammar: 'magick-list' });
  const nodes = await resolver.content(root.id, { content: b(names.map(name => `"${name}"`).join('\n') + '\n') });
  const files = names.filter(name => !name.startsWith('dir'));
  expect(nodes.map(node => s(node.original))).toEqual(files.slice(0, limit - 1));
  expect(nodes.every(node => node.live && !node.upload)).toBe(true);
  expect(resolver.graph().issues.some(issue => issue.reason === 'budget')).toBe(files.length >= limit);
  expect(resolver.graph().issues.some(issue => issue.detail.includes('original runtime operand'))).toBe(mode === 'directories');
  expect(probes).toHaveLength(expectedProbes);
});

it.each([
  ['-read directory -resize directory red.ppm later.ppm', false, ['-read', 'directory'], 5],
  ['-read directory -resize directory', false, [], 4],
  ['-read directory -resize directory unknown later.ppm', undefined, ['-read', 'directory'], 5],
  ['directory unknown red.ppm later.ppm tail.ppm', undefined, ['unknown', 'red.ppm'], 4],
  ['directory unknown red.ppm later.ppm tail.ppm', 'throw', ['unknown', 'red.ppm'], 4],
] as const)('preserves option parameters and advisory classifications: %s (%s)', async (content, unknown, expected, count) => {
  const probes: string[] = [];
  const resolver = new DependencyResolver({
    cwd: b('/work'), budgets: { nodes: 3, bytes: 262144, depth: 4 },
    accessible: async () => false,
    directory: async path => {
      const name = s(path).slice('/work/'.length);
      probes.push(name);
      if (name === 'unknown') {
        if (unknown === 'throw') throw Error('unavailable');
        return unknown;
      }
      return ['directory', '-read', '-resize'].includes(name);
    },
  });
  const root = await resolver.add({ value: b('names.txt'), access: 'read', grammar: 'magick-list' });
  const nodes = await resolver.content(root.id, { content: b(content) });
  expect(nodes.map(node => s(node.original))).toEqual(expected);
  expect(resolver.graph().issues.some(issue => issue.reason === 'budget')).toBe(expected.length > 0);
  expect(resolver.graph().issues.some(issue => issue.detail.includes('directory filtering'))).toBe(content.includes('unknown'));
  expect(probes).toHaveLength(count);
});
