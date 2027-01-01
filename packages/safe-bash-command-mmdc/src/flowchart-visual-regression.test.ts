import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, renderMermaidSvg, verifySceneGeometry } from './index.js';

const dense = `flowchart TB
A[Ingress] --> B[Validate]
A --> D[Audit]
B --> E{Allowed?}
C --> E
D --> F[Store]
E -->|yes| G[Execute]
E -->|no| H[Reject]
G --> F
F --> I[Result]
H --> I
I -. retry .-> A
B --> F
C --> G
D --> H`;

test('dense routing avoids nodes with cursive font measurements', () => {
  const drawingStyle = { fontFamily: 'Chalkboard SE, cursive', styleSvg: (svg: string) => svg };
  for (const theme of ['light', 'dark'] as const) {
    for (const source of [dense, dense.replace('A --> D[Audit]', 'A --> C[Cache]\nA --> D[Audit]')]) {
      assert.ok(renderMermaidSvg(source, { theme, drawingStyle }).svg.includes('Execute'));
    }
  }
});

test('automatic text contrast composites fill opacity over the canvas', () => {
  for (const [theme, fill, expected] of [['dark', '#60a5fa', '#f8fafc'], ['light', '#000000', '#0f172a']] as const) {
    for (const opacity of [0, 0.2]) {
      const scene = layoutMermaid(parseMermaid(`flowchart TB\nA[Readable]\nstyle A fill:${fill},fill-opacity:${opacity}`), { theme });
      assert.equal(scene.nodes[0]!.lines[0]!.color, expected);
    }
  }
  const explicit = layoutMermaid(parseMermaid('flowchart TB\nA[Authored]\nstyle A fill:#60a5fa,fill-opacity:0.2,color:#ff0000'), { theme: 'dark' });
  assert.equal(explicit.nodes[0]!.lines[0]!.color, '#ff0000');
});

test('lined cylinder labels sit below the decorative rings', () => {
  for (const label of ['Storage', 'First<br/>Second<br/>Third<br/>Fourth']) {
    const scene = layoutMermaid(parseMermaid(`flowchart LR\nA@{ shape: lin-cyl, label: "${label}" } --> B[Done]`));
    const node = scene.nodes[0]!;
    const line = node.lines[0]!;
    assert.ok(line.y - line.fontSize >= node.y + node.height * 0.44, 'label crosses lower ring');
    assert.ok(node.lines.at(-1)!.y <= node.y + node.height - 4, 'label spills below cylinder');
    assert.deepEqual(verifySceneGeometry(scene).violations, []);
  }
});
