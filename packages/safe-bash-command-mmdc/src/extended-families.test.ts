import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMermaid, renderMermaidSvg, layoutMermaid } from './index.js';

// Compact cases from Mermaid's documented grammars. Layout is intentionally local.
const examples = {
  requirement: 'requirementDiagram\nrequirement test_req {\nid: 1\ntext: the test text.\nrisk: high\nverifymethod: test\n}\nelement test_entity {\ntype: simulation\n}\ntest_entity - satisfies -> test_req',
  c4: 'C4Context\ntitle System Context\nPerson(customer, "Customer", "A user")\nSystem(system, "Order system", "Handles orders")\nRel(customer, system, "Uses")',
  quadrant: 'quadrantChart\ntitle Reach and engagement\nx-axis Low Reach --> High Reach\ny-axis Low Engagement --> High Engagement\nquadrant-1 Expand\nquadrant-2 Promote\nquadrant-3 Re-evaluate\nquadrant-4 Improve\nCampaign A: [0.3, 0.6]\nCampaign B: [0.7, 0.2]',
  xy: 'xychart-beta\ntitle Sales\nx-axis [jan, feb, mar]\ny-axis "Revenue" 0 --> 100\nbar [20, 60, 40]\nline [30, 70, 50]',
  sankey: 'sankey-beta\nSource,Middle,20\nMiddle,Target,10',
  block: 'block-beta\ncolumns 3\na["Start"] b["Middle"] c["End"]\na --> b\nb --> c'
};
for (const [family, source] of Object.entries(examples)) {
  test(`${family} documented grammar renders and enforces limits`, () => {
    const document = parseMermaid(source);
    assert.equal(document.family, family);
    const result = renderMermaidSvg(source);
    assert.ok(result.svg.startsWith('<svg'));
    assert.ok(result.width > 0 && result.height > 0);
    assert.ok(!result.svg.includes('NaN'));
    assert.throws(() => parseMermaid(source, { limits: { maxNodes: 1 } }), /limit/i);
    assert.throws(() => renderMermaidSvg(source, { limits: { maxOutputBytes: 1 } }), /limit/i);
  });
}
test('existing flowcharts still render labels and edges', () => {
  const document = parseMermaid('flowchart LR\nA[Before] --> B[After]');
  assert.equal(document.edges.length, 1);
  assert.ok(renderMermaidSvg('flowchart LR\nA[Before] --> B[After]').svg.includes('Before'));
});
test('new graph families preserve relationships and labels', () => {
  const requirement = parseMermaid(examples.requirement);
  assert.equal(requirement.edges[0]!.label, 'satisfies');
  assert.ok(renderMermaidSvg(examples.requirement).svg.includes('the test text.'));
  const c4 = parseMermaid(examples.c4);
  assert.deepEqual(c4.edges.map(edge => [edge.from, edge.to, edge.label]), [['customer', 'system', 'Uses']]);
  assert.ok(renderMermaidSvg(examples.sankey).svg.includes('20'));
  assert.deepEqual(parseMermaid(examples.block).nodes.map(node => node.label), ['Start', 'Middle', 'End']);
});
test('charts retain numeric positions and series', () => {
  const quadrant = layoutMermaid(parseMermaid(examples.quadrant));
  const a = quadrant.nodes.find(node => node.id === 'point_0')!;
  const b = quadrant.nodes.find(node => node.id === 'point_1')!;
  assert.ok(a.x < b.x && a.y < b.y);
  const xy = layoutMermaid(parseMermaid(examples.xy));
  assert.ok(xy.nodes.find(node => node.id === 'bar_0_1')!.height > xy.nodes.find(node => node.id === 'bar_0_0')!.height);
  assert.ok(renderMermaidSvg(examples.xy).svg.includes('Revenue'));
});
test('new grammars reject malformed data', () => {
  for (const source of [
    'quadrantChart\nBad: [2, 0]', 'xychart-beta\nbar [NaN]',
    'sankey-beta\na,b,-1', 'sankey-beta\na,b,1\nb,a,1',
    'requirementDiagram\nrequirement a {\ntext: missing close',
    'C4Context\nPerson(a, "A")\nRel(a, missing, "Uses")',
    'block-beta\ncolumns 0\na',
  ]) assert.throws(() => parseMermaid(source), { name: 'MermaidError' });
});

test('nested C4 boundaries and composite blocks retain containment', () => {
  const c4 = 'C4Container\nSystem_Boundary(system, "System") {\nContainer(web, "Web", "TypeScript", "Frontend")\nContainerDb(db, "Database", "SQL")\nRel(web, db, "Reads")\n}';
  assert.ok(renderMermaidSvg(c4).svg.includes('Frontend'));
  const block = 'block-beta\ncolumns 2\nblock:group\ncolumns 2\na b\nend\nc\na --> c';
  assert.ok(renderMermaidSvg(block).svg.includes('<svg'));
  assert.throws(() => parseMermaid(c4, { limits: { maxDepth: 1, maxNodes: 1 } }), /limit/i);
  const spaced = layoutMermaid(parseMermaid('block-beta\ncolumns 4\na:2 space b'));
  assert.ok(spaced.nodes[0]!.width > spaced.nodes[1]!.width);
  assert.ok(spaced.nodes[1]!.x > spaced.nodes[0]!.x + spaced.nodes[0]!.width + 100);
});

test('chart orientation and negative values retain their quantitative meaning', () => {
  const scene = layoutMermaid(parseMermaid('xychart-beta horizontal\nx-axis [a, b]\ny-axis -100 --> 100\nbar [-20, 60]'));
  const a = scene.nodes.find(node => node.id === 'bar_0_0')!;
  const b = scene.nodes.find(node => node.id === 'bar_0_1')!;
  assert.ok(a.x < b.x && a.y < b.y);
  assert.equal(b.width / a.width, 3);
});

test('new families share PNG and cooperative SVG output and cancellation', async () => {
  const { renderMermaidPng, renderMermaidSvgAsync, decodePngToRgba } = await import('./index.js');
  for (const source of Object.values(examples)) {
    assert.equal(decodePngToRgba(renderMermaidPng(source, { width: 240 }).png).width, 240);
    assert.equal((await renderMermaidSvgAsync(source)).svg, renderMermaidSvg(source).svg);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(renderMermaidSvgAsync(source, { signal: controller.signal }), { name: "AbortError" });
    assert.throws(() => renderMermaidSvg(source, { limits: { maxWork: 10 } }), /budget/i);
  }
});

test('labels from new grammars obey the existing sandbox boundary', () => {
  for (const source of [
    'C4Context\nPerson(a, "<script>bad</script>")',
    'C4Context\nPerson(a, "A")\nPerson(b, "B")\nRel(a, b, "<script>bad</script>")',
    'quadrantChart\n"<script>bad</script>": [0.1, 0.2]',
    'sankey-beta\n"<script>bad</script>",b,1',
    'requirementDiagram\nrequirement a {\ntext: <script>bad</script>\n}',
  ]) assert.throws(() => parseMermaid(source), /active content/i);
});

test('Sankey weights produce proportional stroke widths', () => {
  const scene = layoutMermaid(parseMermaid(examples.sankey));
  assert.equal(scene.edges[0]!.strokeWidth / scene.edges[1]!.strokeWidth, 2);
});
