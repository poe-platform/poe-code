import assert from 'node:assert/strict';
import { test } from 'node:test';
import reference from '../testdata/architecture-mermaid-13.json' with { type: 'json' };
import { parseMermaid, layoutMermaid, renderMermaidSvg, renderMermaidSvgAsync, verifySceneGeometry } from './index.js';

for (const fixture of reference.cases) {
  test(`architecture Mermaid 13 reference: ${fixture.name}`, () => {
    if (!fixture.accepted) {
      assert.throws(() => parseMermaid(fixture.source), { code: 'E_SYNTAX' });
      return;
    }
    const document = parseMermaid(fixture.source);
    assert.equal(document.family, 'architecture');
    const scene = layoutMermaid(document);
    const svg = renderMermaidSvg(fixture.source).svg;
    for (const label of fixture.text!) assert.ok(svg.includes(label), label);
    assert.equal(scene.nodes.length, document.nodes.length);
    assert.equal(scene.edges.length, document.edges.length);
    assert.ok(scene.width > 0 && scene.height > 0);
    assert.ok(!svg.includes('NaN'));
    assert.deepEqual(verifySceneGeometry(scene), {ok:true, violations:[]});
  });
}

test('architecture retains containment, port directions, markers, and junctions', () => {
  const doc = parseMermaid(reference.cases[2]!.source);
  assert.equal(doc.groups[1]!.parentId, 'outer');
  assert.equal(doc.nodes.find(n => n.id === 'join')!.groupId, 'inner');
  assert.deepEqual(doc.edges.map(e => [e.from, e.to, e.sourceSide, e.targetSide, e.endMarker]), [
    ['db', 'join', 'right', 'left', 'none'], ['join', 'web', 'top', 'bottom', 'arrow']
  ]);
  const scene = layoutMermaid(doc);
  assert.deepEqual(scene.edges.map(e => [e.sourceNormal, e.targetNormal]), [
    [{x:1,y:0},{x:-1,y:0}], [{x:0,y:-1},{x:0,y:1}]
  ]);
});

test('architecture validates declarations and bounded work', async () => {
  for (const body of ['service a\nservice a', 'service a in missing', 'group a in a', 'service a\na:R -- L:missing', 'junction a[Label]']) {
    assert.throws(() => parseMermaid('architecture-beta\n' + body), { code: 'E_SYNTAX' });
  }
  const source = reference.cases[2]!.source;
  for (const limits of [{maxNodes:1},{maxEdges:1},{maxDepth:1},{maxWork:10},{maxLabelBytes:2}]) {
    assert.throws(() => renderMermaidSvg(source, {limits}), {code:'E_LIMIT'});
  }
  assert.throws(() => renderMermaidSvg(source, {limits:{maxOutputBytes:1}}), {code:'E_LIMIT'});
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(renderMermaidSvgAsync(source, {signal:controller.signal}), {name:'AbortError'});
  assert.equal((await renderMermaidSvgAsync(source)).svg, renderMermaidSvg(source).svg);
});

test('architecture group connections attach to the selected boundary', () => {
  const scene = layoutMermaid(parseMermaid(reference.cases[4]!.source));
  const group = scene.groups[0]!;
  assert.equal(scene.edges[0]!.sourcePort.x, group.x + group.width);
  const arrows = parseMermaid(reference.cases[3]!.source).edges[0]!;
  assert.equal(arrows.startMarker, 'arrow');
  assert.equal(arrows.endMarker, 'arrow');
  assert.equal(arrows.label, 'reads');
});

test('architecture connections stay outside their endpoint interiors', () => {
  const sources = [reference.cases[2]!.source];
  for (const from of ['L','R','T','B']) for (const to of ['L','R','T','B']) sources.push(`architecture-beta\nservice a(server)[A]\nservice b(server)[B]\na:${from} --> ${to}:b`);
  for (const source of sources) {
  const scene = layoutMermaid(parseMermaid(source));
  for (const edge of scene.edges) {
    for (const node of scene.nodes.filter(n => n.id === edge.from || n.id === edge.to)) {
      for (let i = 1; i < edge.points.length; i++) {
        const a = edge.points[i-1]!, b = edge.points[i]!;
        const left = node.x+1, right = node.x+node.width-1;
        const top = node.y+1, bottom = node.y+node.height-1;
        const crosses = a.x === b.x
          ? a.x > left && a.x < right && Math.max(a.y,b.y) > top && Math.min(a.y,b.y) < bottom
          : a.y > top && a.y < bottom && Math.max(a.x,b.x) > left && Math.min(a.x,b.x) < right;
        assert.ok(!crosses, `${source}: ${edge.id} crosses ${node.id}`);
      }
    }
  }
  }
});
