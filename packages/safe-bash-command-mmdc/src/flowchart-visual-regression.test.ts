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

test('hourglass and crossed-circle labels clear the intact outlines and crossing lines', () => {
  for (const shape of ['hourglass', 'cross-circ']) {
    for (const label of ['Collate', 'First<br/>Second<br/>Third', 'Long label that needs wrapping across several lines']) {
      for (const fontSize of [13, 15, 24]) {
        for (const direction of ['LR', 'RL', 'TB', 'BT']) {
          const source = `flowchart ${direction}\nBefore --> A@{ shape: ${shape}, label: "${label}" } --> After\nstyle A font-size:${fontSize}px`;
          const scene = layoutMermaid(parseMermaid(source));
          const node = scene.nodes.find(n => n.id === 'A')!;
          assert.equal(node.shape, shape);
          if (shape === 'cross-circ') assert.equal(node.width, node.height);
          const cx = node.x + node.width / 2, cy = node.y + node.height / 2;
          for (const line of node.lines) {
            const top = line.y - line.fontSize, bottom = line.y + line.fontSize * 0.25;
            for (const x of [line.x - line.width / 2 - 3, line.x + line.width / 2 + 3]) {
              assert.ok(top >= node.y + 3, `${shape}: label crosses top outline`);
              if (shape === 'hourglass') {
                assert.ok(bottom < node.y + node.height / 2 - Math.abs(x - cx) * node.height / node.width - 3, 'label intersects hourglass diagonal');
              } else {
                assert.ok(bottom < cy - Math.abs(x - cx) - 3, 'label intersects circle diagonal');
                assert.ok(Math.hypot(x - cx, top - cy) < node.width / 2 - 2, 'label crosses circle outline');
              }
            }
          }
          assert.deepEqual(verifySceneGeometry(scene).violations, []);
          assert.ok(renderMermaidSvg(source).svg.includes('data-id="A"'));
        }
      }
    }
  }
});

for (const shape of ['stateStart', 'stateEnd']) test(`parallel incoming edges retain orthogonal terminals on ${shape}`, () => {
  const source = `flowchart BT\nEnd@{ shape: ${shape}, label: "End" }\nStart -->|go| End\nStart --> End`;
  for (const theme of ['light', 'dark'] as const) for (const drawingStyle of [undefined, { fontFamily: 'Chalkboard SE, cursive', styleSvg: (svg: string) => svg }]) {
    assert.ok(renderMermaidSvg(source, { theme, drawingStyle }).svg.includes('<circle'));
  }
});

test('converging cursive edges preserve fractional circle port offsets', () => {
  const source = `flowchart LR
N4@{ shape: circle, label: "Café Δ 4" }
N1 --> N2
N2 -->|go| N3
N3 --> N4
N4 -->|go| N5
N1 --> N5
N2 --> N5
N3 --> N5
N4 --> N5`;
  const drawingStyle = { fontFamily: 'Chalkboard SE, cursive', styleSvg: (svg: string) => svg };
  assert.ok(renderMermaidSvg(source, { theme: 'dark', drawingStyle }).svg.includes('Café Δ 4'));
});
