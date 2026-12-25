import assert from 'node:assert/strict';
import { test } from 'node:test';
import reference from '../testdata/stroke-dasharray-mermaid-12.json' with { type: 'json' };
import { renderMermaidSvg } from './index.js';

for (const fixture of reference.cases) test(`Mermaid 12.2.0 authored dash reference: ${fixture.name}`, () => {
  const svg = renderMermaidSvg(fixture.source).svg;
  const target = svg.slice(svg.indexOf(`class="mmdc-${fixture.target}"`)).split('</g>')[0]!;
  if (fixture.dash.length) assert.ok(target.includes(`stroke-dasharray="${fixture.dash.join(' ')}"`));
  else assert.ok(!target.includes('stroke-dasharray'));
  if (fixture.stroke) assert.ok(target.includes(`stroke="${fixture.stroke}"`));
  if (fixture.width) assert.ok(target.includes(`stroke-width="${fixture.width}"`));
});

test('class dash styles merge with node overrides and link defaults', () => {
  const svg = renderMermaidSvg('flowchart LR\nA:::dashed -.-> B\nclassDef dashed stroke-dasharray:8 4\nstyle A stroke:#ff0000\nlinkStyle default stroke-dasharray:3 2\nlinkStyle 0 stroke-dasharray:none').svg;
  const node = svg.slice(svg.indexOf('class="mmdc-node dashed"')).split('</g>')[0]!;
  assert.ok(node.includes('stroke-dasharray="8 4"'));
  assert.ok(node.includes('stroke="#ff0000"'));
  const edge = svg.slice(svg.indexOf('class="mmdc-edge"')).split('</g>')[0]!;
  assert.ok(edge.includes('stroke-dasharray="none"'));
});

test('authored dash output stays bounded and rejects invalid or injected values', () => {
  for (const value of ['-1 4', 'Infinity', 'NaN', '8" onload="alert(1)', '8px 4evil']) {
    assert.throws(() => renderMermaidSvg(`flowchart LR\nA\nstyle A stroke-dasharray:${value}`));
  }
  assert.throws(() => renderMermaidSvg(reference.cases[0]!.source, { limits: { maxOutputBytes: 100 } }));
});

test('numeric dash lengths and solid patterns reach SVG', () => {
  for (const value of ['2px 3px 4px', '.5 1e1', '0 0', 'none']) {
    assert.ok(renderMermaidSvg(`flowchart LR\nA\nstyle A stroke-dasharray:${value}`).svg.includes(`stroke-dasharray="${value}"`));
  }
  assert.throws(() => renderMermaidSvg(`flowchart LR\nA\nstyle A stroke-dasharray:${'1 '.repeat(10001)}`));
});
