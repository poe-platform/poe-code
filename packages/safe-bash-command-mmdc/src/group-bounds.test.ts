import assert from "node:assert/strict";
import { it } from "node:test";
import { parseMermaid } from "./parser.js";
import { layoutGraphDocument } from "./layout/graph.js";
import { rectsIntersect } from "./geometry.js";
import type { Rect } from "./contracts.js";

function contains(parent: Rect, child: Rect) {
  assert.ok(parent.x < child.x && parent.y < child.y &&
    parent.x + parent.width > child.x + child.width &&
    parent.y + parent.height > child.y + child.height);
}

for (const direction of ["TB", "LR", "RL", "BT"]) {
  it(`keeps external cycle members outside nested groups in ${direction}`, () => {
    const scene = layoutGraphDocument(parseMermaid(`flowchart ${direction}
subgraph Cloud
subgraph Core
A[API] --> B[(Data)]
end
C[Cache] --> A
end
D[Mobile] --> C
B -->|notify| D`));
    const [cloud, core] = scene.groups;
    contains(cloud!, core!);
    for (const node of scene.nodes) {
      if (node.id === "D") assert.ok(!rectsIntersect(cloud!, node, 0));
      else if (node.id === "C") {
        contains(cloud!, node);
        assert.ok(!rectsIntersect(core!, node, 0));
      } else contains(core!, node);
    }
    assert.equal(scene.edges.length, 4);
  });
}

it("contains the state return path and its label while retaining boundary transitions", () => {
  const scene = layoutGraphDocument(parseMermaid(`stateDiagram-v2
[*] --> Pending
Pending --> Active : autorisé
state Active {
 [*] --> Working
 Working --> Paused : pausa
 Paused --> Working : continuar
 Working --> [*]
}
Active --> [*] : 完了`));
  const active = scene.groups[0]!;
  const edge = scene.edges.find(e => e.from === "Paused" && e.to === "Working")!;
  for (const point of edge.points) contains(active, { ...point, width: 0, height: 0 });
  contains(active, edge.labelPill!);
  assert.equal(scene.edges.find(e => e.from === "Pending")!.targetPort.y, active.y);
  assert.equal(scene.edges.at(-1)!.sourcePort.y, active.y + active.height);
});

it("measures the parent after separating sibling groups", () => {
  const scene = layoutGraphDocument(parseMermaid(`flowchart TD
subgraph Outer
subgraph Left
A --> B
end
subgraph Right
C --> D
end
end
A --> D
C --> B`));
  const [outer, left, right] = scene.groups;
  contains(outer!, left!);
  contains(outer!, right!);
  assert.ok(!rectsIntersect(left!, right!, 24));
  for (const node of scene.nodes) contains(node.groupId === "Left" ? left! : right!, node);
});

it("propagates internal return bounds through nested states", () => {
  const scene = layoutGraphDocument(parseMermaid(`stateDiagram-v2
state Outer {
 state Inner {
  First --> Second
  Second --> First : retry connecting
 }
}`));
  const [outer, inner] = scene.groups;
  contains(outer!, inner!);
  const edge = scene.edges.find(e => e.from === "Second")!;
  for (const point of edge.points) contains(inner!, { ...point, width: 0, height: 0 });
  contains(inner!, edge.labelPill!);
});
