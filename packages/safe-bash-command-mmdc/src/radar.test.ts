import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMermaid } from './parser.js';
import { layoutMermaid } from './layout.js';
import { serializeSceneToSvg } from './svg.js';

const source = 'radar-beta\n axis A, B, C\n curve c{1,2,3}';
test('radar fixture draws labeled axes and proportional closed curves', () => {
  const scene = layoutMermaid(parseMermaid(source));
  assert.equal(scene.family, 'radar');
  const curve = scene.edges.find(edge => edge.id === 'radar_curve_0')!;
  assert.equal(curve.points.length, 4);
  assert.deepEqual(curve.points[0], curve.points[3]);
  const origin = scene.edges.find(edge => edge.id === 'radar_axis_0')!.points[0]!;
  const radii = curve.points.slice(0, 3).map(p => Math.hypot(p.x - origin.x, p.y - origin.y));
  assert.ok(Math.abs(radii[1]! / radii[0]! - 2) < 1e-9);
  assert.ok(Math.abs(radii[2]! / radii[0]! - 3) < 1e-9);
  const svg = serializeSceneToSvg(scene);
  for (const label of ['A', 'B', 'C', 'c']) assert.ok(svg.includes(`>${label}</text>`));
});

import reference from './fixtures/radar-mermaid-13.json' with { type: 'json' };
import { MermaidBudget, admitMermaidLimits } from './contracts.js';
import { parseMermaidSteps } from './parser.js';
import { layoutMermaidSteps } from './layout.js';
import { escapeXml } from './svg.js';

for (const fixture of reference.cases) test(`Mermaid 13 radar reference: ${fixture.id}`, () => {
  if (!fixture.accepted) {
    assert.throws(() => parseMermaid(fixture.source), { code: 'E_SYNTAX' });
    return;
  }
  const scene = layoutMermaid(parseMermaid(fixture.source));
  assert.equal(scene.edges.filter(edge => edge.id.startsWith('radar_axis_')).length, fixture.axes!.length);
  assert.equal(scene.edges.filter(edge => edge.id.startsWith('radar_curve_')).length, fixture.curves!.length);
  assert.equal(scene.edges.filter(edge => edge.id.startsWith('radar_grid_')).length, fixture.rings);
  const svg = serializeSceneToSvg(scene);
  for (const label of fixture.texts!) assert.ok(svg.includes(`>${escapeXml(label)}</text>`), label);
  assert.ok(!svg.includes('NaN') && !svg.includes('Infinity'));
});

test('radar named values follow axes, scale bounds clip, and legends are optional', () => {
  const named = parseMermaid(reference.cases[1]!.source);
  assert.deepEqual(named.radar!.curves.map(c => c.values), [[1, 2, 3], [3, 3, 3]]);
  const scene = layoutMermaid(parseMermaid(reference.cases[4]!.source));
  const origin = scene.edges.find(e => e.id === 'radar_axis_0')!.points[0]!;
  const points = scene.edges.find(e => e.id === 'radar_curve_0')!.points;
  const radii = points.slice(0, 3).map(p => Math.hypot(p.x - origin.x, p.y - origin.y));
  assert.ok(radii[0]! < 1e-9);
  assert.ok(Math.abs(radii[1]! / radii[2]! - 0.25) < 1e-9);
  const hidden = layoutMermaid(parseMermaid(reference.cases[2]!.source));
  assert.ok(!hidden.nodes.some(n => n.id.startsWith('radar_legend_')));
});

test('radar parsing, layout and output obey budgets and cancellation', () => {
  for (const limits of [{ maxNodes: 2 }, { maxEdges: 1 }, { maxTokens: 5 }, { maxWork: 10 }, { maxLabelBytes: 1 }]) {
    assert.throws(() => parseMermaid(source.replace('A,', 'Long,'), { limits }), { code: 'E_LIMIT' });
  }
  assert.throws(() => layoutMermaid(parseMermaid(source), { limits: { maxMemoryBytes: 100 } }), { code: 'E_LIMIT' });
  const outputBudget = new MermaidBudget(admitMermaidLimits({ maxOutputBytes: 10 }));
  assert.throws(() => serializeSceneToSvg(layoutMermaid(parseMermaid(source)), outputBudget), { code: 'E_LIMIT' });
  for (const phase of ['parse', 'layout']) {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const work = phase === 'parse' ? parseMermaidSteps(source, options) : layoutMermaidSteps(parseMermaid(source), options);
    for (let i = 0; i < 10; i++) assert.equal(work.next().done, false);
    controller.abort();
    assert.throws(() => { while (!work.next().done) { /* drain to the next budget check */ } }, { code: 'E_CANCELLED' });
  }
});

test('radar rejects malformed and active labels and keeps extreme grids bounded', () => {
  for (const body of ['axis A, B, C\ncurve c{}', 'axis A\ncurve c{1e3}', 'axis A\ncurve c{.5}', 'axis A\ncurve c{1,}', 'axis A\ncurve c{1}\nshowLegend yes']) {
    assert.throws(() => parseMermaid(`radar-beta\n${body}`), { code: 'E_SYNTAX' });
  }
  assert.throws(() => parseMermaid('radar-beta\naxis A["<script>"]'), { code: 'E_UNSUPPORTED' });
  assert.throws(() => layoutMermaid(parseMermaid(`${source}\nticks 0.000000001`)), { code: 'E_LIMIT' });
});

import { renderMermaidSvg, renderMermaidPng } from './command.js';
import { decodePngToRgba } from './png.js';

test('public radar renderers admit the scene bounds for all recorded fixtures and tall legends', () => {
  for (const fixture of reference.cases.filter(c => c.accepted)) {
    assert.equal(renderMermaidSvg(fixture.source).family, 'radar');
  }
  const tall = `${source}\n${Array.from({ length: 30 }, (_, i) => `curve c${i}{1,2,3}`).join('\n')}`;
  assert.equal(renderMermaidSvg(tall).family, 'radar');
  assert.equal(decodePngToRgba(renderMermaidPng(source, { width: 160 }).png).width, 160);
});
