import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, verifySceneGeometry } from './index.js';
import { flowchartContours } from './flowchart-shapes.js';

for (const shape of ['bolt', 'lean-l', 'lean-r', 'trap-b', 'trap-t', 'bow-rect', 'odd', 'tri', 'flip-tri']) {
  test(`${shape} keeps multiline and long labels inside its silhouette`, () => {
    for (const label of ['Line one<br/>Line two', 'A long label to wrap cleanly', 'First<br/>Second<br/>Third<br/>Fourth']) {
      for (const fontSize of [13, 15, 24]) {
        for (const direction of ['TB', 'BT', 'LR', 'RL']) {
          const source = `flowchart ${direction}\nBefore --> A@{ shape: ${shape}, label: "${label}" } --> After\nstyle A font-size:${fontSize}px`;
          const scene = layoutMermaid(parseMermaid(source));
          const node = scene.nodes.find(n => n.id === 'A')!;
          const polygon = flowchartContours(node)![0]!.points;
          for (const line of node.lines) {
            for (const x of [line.x - line.width / 2 - 3, line.x + line.width / 2 + 3]) {
              for (const y of [line.y - line.fontSize - 3, line.y + line.fontSize * 0.25 + 3]) {
                let inside = false;
                for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
                  const a = polygon[i]!, b = polygon[j]!;
                  if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
                }
                assert.ok(inside, `${shape} ${fontSize}px ${direction}: label '${line.text}' crosses its contour at (${x}, ${y})`);
              }
            }
          }
          assert.deepEqual(verifySceneGeometry(scene).violations, []);
        }
      }
    }
  });
}
