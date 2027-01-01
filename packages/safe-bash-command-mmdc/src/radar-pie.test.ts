import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMermaid } from './parser.js';
import { layoutMermaid } from './layout.js';
import { serializeSceneToSvg } from './svg.js';

test('tiny positive pie shares retain counts and differ from zero', () => {
  const scene = layoutMermaid(parseMermaid('pie showData\n"Core": 9989\n"Tiny": 1\n"Small": 10\n"None": 0'));
  assert.deepEqual(scene.nodes.map(node => node.lines[0]!.text), [
    'Core [9989] (99.9%)', 'Tiny [1] (<0.1%)', 'Small [10] (0.1%)', 'None [0] (0.0%)'
  ]);
  assert.ok(serializeSceneToSvg(scene).includes('&lt;0.1%'));
});

const radar = 'radar-beta\naxis North, East, South, West\ncurve low{990,992,994,996}\ncurve high{1000,998,996,994}\nmin 990\nmax 1000\ngraticule circle\nticks 5';
for (const theme of ['light', 'dark', { accent: '#008844', edge: '#aa3366' }] as const) {
  test(`radar series and swatches match in ${JSON.stringify(theme)}`, () => {
    const scene = layoutMermaid(parseMermaid(radar), { theme });
    const edge = (id: string) => scene.edges.find(e => e.id === id)!;
    for (const [i, color] of [scene.theme.accent, scene.theme.edge].entries()) {
      const curve = edge(`radar_curve_${i}`);
      const key = edge(`radar_swatch_${i}`);
      assert.equal(curve.stroke, color);
      assert.equal(key.stroke, color);
      assert.equal(curve.lineStyle, i ? 'dotted' : 'solid');
      assert.equal(key.lineStyle, curve.lineStyle);
      assert.ok(curve.strokeWidth > edge('radar_axis_0').strokeWidth);
    }
  });
}

test('nonzero radar domain stays visible without a legend', () => {
  const scene = layoutMermaid(parseMermaid(radar + '\nshowLegend false'));
  const scale = scene.nodes.find(node => node.id === 'radar_scale')!;
  assert.equal(scale.lines[0]!.text, 'Scale 990–1000');
  assert.ok(scale.y > Math.max(...scene.nodes.filter(n => n !== scale).map(n => n.y + n.height)));
  assert.ok(scale.y + scale.height <= scene.height);
});
