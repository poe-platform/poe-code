import assert from 'node:assert/strict';
import { test } from 'node:test';
import reference from '../testdata/fill-opacity-mermaid-12.json' with { type: 'json' };
import { layoutMermaid, parseMermaid, renderMermaidSvg } from './index.js';

for (const fixture of reference.cases) test(`Mermaid 12.2.0 fill opacity: ${fixture.name}`, () => {
  const svg = renderMermaidSvg(fixture.source).svg;
  const target = svg.slice(svg.indexOf(`class="mmdc-${fixture.target}`)).split('</g>')[0]!;
  if (fixture.opacity !== 1) assert.ok(target.includes(`fill-opacity="${fixture.opacity}"`), target);
  else assert.ok(!target.includes('fill-opacity'));
  assert.ok(!target.slice(target.indexOf('<text')).includes('fill-opacity'));
  if (fixture.name === 'stroke control') {
    assert.ok(target.includes('stroke="#ff0000"'));
    assert.ok(target.includes('stroke-width="3"'));
  }
});

test('fill opacity merges classes and defaults, retains zero, and clamps CSS percentages', () => {
  const scene = layoutMermaid(parseMermaid('flowchart LR\nA:::faded --> B\nclassDef default fill-opacity:75%\nclassDef faded fill-opacity:0.25\nstyle A fill-opacity:0,stroke:#ff0000\nlinkStyle default fill-opacity:0.5\nlinkStyle 0 fill-opacity:25%'));
  assert.equal(scene.nodes[0]!.fillOpacity, 0);
  assert.equal(scene.nodes[1]!.fillOpacity, 0.75);
  assert.equal(scene.edges[0]!.fillOpacity, 0.25);
  for (const [value, expected] of [['-1', 0], ['2', 1], ['150%', 1]] as const) {
    assert.equal(layoutMermaid(parseMermaid(`flowchart LR\nA\nstyle A fill-opacity:${value}`)).nodes[0]!.fillOpacity, expected);
  }
});

test('fill opacity rejects malformed values and preserves output limits', () => {
  for (const value of ['', 'NaN', 'Infinity', '0.5px', '0.5" onload="alert(1)', '0x1']) {
    assert.throws(() => renderMermaidSvg(`flowchart LR\nA\nstyle A fill-opacity:${value}`));
  }
  assert.throws(() => renderMermaidSvg(reference.cases[0]!.source, { limits: { maxOutputBytes: 100 } }));
});
