import { afterEach, expect, it, vi } from 'vitest';
import { ImageMagickLexer } from './imagemagick-lex.js';
import { DependencyResolver } from './resolver.js';
import type { AccessGraph } from './resolution-types.js';

const b = (value: string) => new TextEncoder().encode(value);
afterEach(() => vi.restoreAllMocks());

it.each(['', "'unfinished"])("tokenizes an observed script once with trailing %j and preserves its graph", async suffix => {
  const finish = vi.spyOn(ImageMagickLexer.prototype, 'finish');
  for (const separator of ['\n', '\r\n']) {
    for (const count of [8, 256]) {
      const names = Array.from({ length: count }, (_, index) => `part ${index % 5}雪.png`);
      const content = b(['xc:red', ...names.map(name => `-write '${name}'`), suffix].join(separator));
      for (const nodes of [1, 4, count + 2]) {
        const resolver = new DependencyResolver({ cwd: b('/images'), budgets: { nodes, bytes: 262144, depth: 4 } });
        const root = await resolver.add({ value: b('scripts/sample.txt'), access: 'read', grammar: 'magick-script' });
        const expected: AccessGraph = {
          nodes: [root], edges: [], status: suffix || nodes < count + 2 ? 'incomplete' : 'live',
          issues: [
            { node: 0, reason: 'live', detail: 'Frontend argv at index 0: runtime filesystem bridge owns all actual accesses and effects' },
            { node: 0, reason: 'live', detail: 'Frontend argv at index 0: native script stream and runtime dependencies' },
            ...(suffix ? [{ node: 0, reason: 'syntax' as const, detail: 'Frontend __observed_script__ at index 0: incomplete script token' }] : []),
            { node: 0, reason: 'live', detail: 'Frontend __observed_script__ at index 0: filesystem-sensitive coder or literal filename' },
          ],
        };
        for (let id = 1; id < Math.min(nodes, count + 2); id++) {
          const value = b(id === 1 ? 'xc:red' : names[id - 2]);
          const location = b('/images/' + names[id - 2]);
          expected.nodes.push({
            id, parent: 0, value, original: value, access: id === 1 ? 'read' : 'write',
            kind: id === 1 ? 'synthetic' : 'path', literal: id !== 1,
            base: { kind: 'directory', value: b('/images') },
            ...(id === 1 ? {} : { path: value, location, readerLocation: location }),
            source: '__observed_script__', index: id === 1 ? 0 : (id - 2) * 2 + 1,
            stage: 'runtime', trace: [], live: true, upload: false,
            timing: { order: id, stage: 'runtime', certainty: 'predicted' },
          });
          expected.edges.push({ from: 0, to: id, kind: 'depends-on' });
          if (id > 1) expected.edges.push({ from: id - 1, to: id, kind: 'before' });
        }
        if (nodes < count + 2) {
          expected.issues.push({ node: 0, reason: 'budget', detail: 'Content expansion exceeds explicit budget' });
        } else if (suffix) {
          expected.issues.push({ node: 0, reason: 'syntax', detail: 'Incomplete script token; earlier operations remain ordered' });
        }
        finish.mockClear();
        await resolver.content(root.id, { content });
        expect(resolver.graph()).toEqual(expected);
        expect.soft(finish.mock.results.map(result => result.value.tokens.length)).toEqual([1 + count * 2]);
      }
    }
  }
});
