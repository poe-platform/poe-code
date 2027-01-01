import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutMermaid } from "./layout.js";
import { parseMermaid } from "./parser.js";
import { rectsIntersect, verifySceneGeometry } from "./geometry.js";

const diagrams = {
  decision: `flowchart TD
A([Start]) --> B{Ready?}
B -->|busy| B
B -->|yes| C[[Send]]
C -->|timeout| B
C --> D((Done))`,
  siblings: `flowchart LR
subgraph West
A[Read] --> B[Check]
end
subgraph East
C[Write] --> D[Commit]
end
A -->|sync| D
B -->|push| C
D -->|retry| B`,
  bipartite: `flowchart TB
A -->|red| X
A -->|blue| Y
A -->|green| Z
B --> X
B --> Y
B --> Z
C --> X
C --> Y
C --> Z`,
  worker: `flowchart BT
A[(Queue)] --> B[Worker]
B --> C{Success?}
C -->|failed| A
C -->|passed| D([Publish])
B -->|heartbeat| B`,
  renewal: `flowchart TD
A{Is the account still eligible for renewal?} -->|approved by regional operations| B[Renew]
A -->|requires additional verification| C[Review]
C -->|manual override| B
C -->|missing documents| A`,
  nested: `flowchart TD
subgraph Platform
subgraph Storage
subgraph Primary
A[(Leader)] --> B[(Replica)]
end
C[Backup]
end
D[Proxy]
end
D --> A
B -->|snapshot| C
C -.->|restore| A`,
  employee: `erDiagram
EMPLOYEE |o--o{ EMPLOYEE : "reports to"
EMPLOYEE }o--o{ PROJECT : "développe à distance"
DEPARTMENT ||--o{ EMPLOYEE : "所属する"
EMPLOYEE {
 string international_employee_number PK
 string preferred_display_name
}`,
  architecture: `architecture-beta
group api(cloud)[Regional API]
service db(database)[Primary database] in api
service worker(server)[Reconciliation worker] in api
service disk(disk)[Archive] in api
service user(internet)[External client]
user:R --> L:worker
worker:T --> B:db
worker:R --> L:disk`
};

for (const key of ["decision", "worker", "employee"] as const) {
  test(key + " loop clears both the node and return marker", () => {
    const scene = layoutMermaid(parseMermaid(diagrams[key]));
    assert.deepEqual(verifySceneGeometry(scene).violations, []);
    const loop = scene.edges.find(e => e.from === e.to)!;
    assert.ok(loop.labelPill!.x >= loop.endMarker!.tip.x + 12);
  });
}

test("a shallow decision receives its return arrow at the side vertex", () => {
  const scene = layoutMermaid(parseMermaid(diagrams.renewal));
  const node = scene.nodes.find(n => n.id === "A")!;
  assert.equal(scene.edges.find(e => e.to === "A")!.endMarker!.tip.x, node.x + node.width);
});

for (const key of ["siblings", "nested"] as const) {
  test(key + " labels clear group borders", () => {
    const scene = layoutMermaid(parseMermaid(diagrams[key]));
    for (const { labelPill: p } of scene.edges) if (p) for (const g of scene.groups) {
      if (rectsIntersect(p, g)) {
        assert.ok(p.x > g.x && p.x + p.width < g.x + g.width &&
          p.y > g.y + g.headerHeight && p.y + p.height < g.y + g.height);
      }
    }
  });
}

for (const key of ["architecture", "TB", "BT", "LR", "RL"]) {
  const source = key === "architecture" ? diagrams.architecture : diagrams.bipartite.replace("TB", key);
  test(key + " independent paths share no tracks and clear unrelated labels", () => {
    const scene = layoutMermaid(parseMermaid(source));
    const segments = scene.edges.flatMap(edge => edge.points.slice(1).map((b, i) => {
      const a = edge.points[i]!;
      return { edge, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
        width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
    }));
    for (const a of segments) for (const b of segments) {
      if (a.edge === b.edge) continue;
      if (b.edge.labelPill) assert.ok(!rectsIntersect(a, b.edge.labelPill, 2));
      if (!a.height && !b.height && a.y === b.y) assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x);
      if (!a.width && !b.width && a.x === b.x) assert.ok(a.y + a.height <= b.y || b.y + b.height <= a.y);
    }
  });
}

test("a nested return stays inside the shared storage group", () => {
  const scene = layoutMermaid(parseMermaid(diagrams.nested));
  const storage = scene.groups.find(g => g.id === "Storage")!;
  const restore = scene.edges.find(e => e.from === "C")!;
  assert.ok(restore.points.every(p => p.x > storage.x && p.x < storage.x + storage.width));
  const pill = restore.labelPill!;
  assert.ok(pill.x > storage.x && pill.x + pill.width < storage.x + storage.width);
  assert.deepEqual(verifySceneGeometry(scene).violations, []);
});

test("a composite return label clears the opposing transition", () => {
  const scene = layoutMermaid(parseMermaid(`stateDiagram-v2
[*] --> Pending
Pending --> Active : autorisé
state Active {
 [*] --> Working
 Working --> Paused : pausa
 Paused --> Working : continuar
 Working --> [*]
}
Active --> [*] : 完了`));
  const pill = scene.edges.find(e => e.from === "Paused")!.labelPill!;
  const forward = scene.edges.find(e => e.to === "Paused")!;
  for (const [i, b] of forward.points.slice(1).entries()) {
    const a = forward.points[i]!;
    assert.ok(!rectsIntersect(pill, { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }, 2));
  }
});
