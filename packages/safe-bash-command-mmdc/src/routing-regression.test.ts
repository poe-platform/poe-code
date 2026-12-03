import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutMermaid } from "./layout.js";
import { parseMermaid } from "./parser.js";
import { verifySceneGeometry } from "./geometry.js";

test("measured label slots keep unequal adjacent-rank pipelines readable", () => {
  for (const direction of ["LR", "RL", "TD", "BT"]) {
    const scene = layoutMermaid(parseMermaid(`flowchart ${direction}
      E --> S
      S --> PS["Shared request package<br>Service instance"]
      W --> PW["Same package<br>Worker instance"]
      PS -->|"provider network calls"| V["Providers / configured gateways"]
      PW -->|"provider network calls"| V
      PS <-->|"network adapters"| D["Catalog / billing / telemetry"]
      PW <-->|"network adapters"| D
      W <--> A`));
    assert.deepEqual(verifySceneGeometry(scene).violations, [], direction);
    for (const edge of scene.edges) {
      const pill = edge.labelPill;
      if (!pill) continue;
      assert.equal(pill.stroke, "transparent");
      assert.ok(pill.lines.every(line => line.fontSize === 13));
      const x = pill.x + pill.width / 2, y = pill.y + pill.height / 2;
      assert.ok(edge.points.slice(1).some((b, i) => {
        const a = edge.points[i]!;
        const px = Math.max(Math.min(a.x, b.x), Math.min(Math.max(a.x, b.x), x));
        const py = Math.max(Math.min(a.y, b.y), Math.min(Math.max(a.y, b.y), y));
        return Math.hypot(x - px, y - py) <= 1;
      }), `${direction}: detached label on ${edge.id}`);
    }
    if (direction === "LR") for (const edge of scene.edges.filter(e => e.from === "PS" || e.from === "PW")) {
      const a = scene.nodes.find(n => n.id === edge.from)!;
      const b = scene.nodes.find(n => n.id === edge.to)!;
      assert.ok(edge.points.every(p => p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y + a.height, b.y + b.height)), `${edge.from} -> ${edge.to} takes an unnecessary outer rail`);
      assert.equal(edge.targetNormal.x, -1);
    }
  }
});
