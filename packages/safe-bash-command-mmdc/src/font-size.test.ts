import assert from 'node:assert/strict';
import { test } from 'node:test';
import reference from '../testdata/font-size-mermaid-12.json' with { type: 'json' };
import { layoutMermaid } from './layout.js';
import { parseMermaid } from './parser.js';
import { renderMermaidSvg } from './index.js';

for (const fixture of reference.cases) test(`Mermaid 12.2.0 font-size reference: ${fixture.name}`, () => {
  const { svg } = renderMermaidSvg(fixture.source);
  const scene = layoutMermaid(parseMermaid(fixture.source));
  const boxes = [...scene.nodes, ...scene.edges.flatMap(edge => edge.labelPill ? [edge.labelPill] : [])];
  const box = boxes.find(box => box.lines.some(line => line.text === fixture.target))!;
  const line = box.lines.find(line => line.text === fixture.target)!;
  if (fixture.name === 'stroke control') {
    assert.equal(line.fontSize, 13);
    assert.ok(svg.includes('stroke="#ff0000"'));
    assert.ok(svg.includes('stroke-width="3"'));
  } else {
    assert.equal(line.fontSize, fixture.fontSize);
    assert.ok(svg.includes(`font-size="${fixture.fontSize}"`));
  }
  assert.ok(line.x - line.width / 2 >= box.x);
  assert.ok(line.x + line.width / 2 <= box.x + box.width);
  assert.ok(line.y - line.fontSize >= box.y);
  assert.ok(line.y <= box.y + box.height);
});

test('font sizes merge with classes, node overrides and link defaults before multiline layout', () => {
  const source = 'flowchart TB\nA["Alpha<br/>Beta"]:::large -->|Alpha| B\nclassDef default font-size:20px\nclassDef large font-size:30px\nstyle A font-size:40px,color:#ff0000\nlinkStyle default font-size:30px\nlinkStyle 0 font-size:24px';
  const { svg } = renderMermaidSvg(source);
  const scene = layoutMermaid(parseMermaid(source));
  assert.deepEqual(scene.nodes[0]!.lines.map(line => line.fontSize), [40, 40]);
  assert.equal(scene.nodes[1]!.lines[0]!.fontSize, 20);
  assert.equal(scene.edges[0]!.labelPill!.lines[0]!.fontSize, 24);
  assert.ok(scene.nodes[0]!.lines[1]!.y - scene.nodes[0]!.lines[0]!.y >= 40);
  assert.ok(svg.includes('fill="#ff0000"'));
});

test('font size validation preserves escaping and output limits', () => {
  for (const value of ['-1px', 'NaN', 'Infinity', '1e300px', '', '30px" onload="alert(1)', '30evil']) {
    assert.throws(() => renderMermaidSvg(`flowchart LR\nA\nstyle A font-size:${value}`), value);
  }
  const { svg } = renderMermaidSvg('flowchart LR\nA["Alpha & Beta"]\nstyle A font-size:30px');
  assert.ok(svg.includes('Alpha &amp; Beta'));
  assert.throws(() => renderMermaidSvg(reference.cases[0]!.source, { limits: { maxOutputBytes: 100 } }));
});
