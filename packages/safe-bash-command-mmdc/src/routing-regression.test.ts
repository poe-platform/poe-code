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

test("return paths retain their outer rail when an intervening node blocks the exit", () => {
  const source = `flowchart LR
    UI["UI<br>(Chat, Auth, Billing)"] -- "Private API<br>Client calls" --> SVC["Agent Service<br>(Client + Worker APIs)"]
    SVC -- "RLS Scoped" --> DB[("RDS PostgreSQL<br>Sessions, Turns, Outbox")]
    SVC -- "SQS Queues" --> INF["Inference Workers<br>(LLM & Image Models)"]
    SVC -- "SQS Queues" --> TOOL["Tool Workers<br>(Web Search, APIs)"]
    INF -- "Worker API<br>Claim / Stream / Result" --> SVC
    TOOL -- "Worker API<br>Claim / Stream / Result" --> SVC
    INF --> MP["Model Proxy"]
    SVC -- "Auth & Capture" --> MB["Monetization Bridge"]`;
  assert.deepEqual(verifySceneGeometry(layoutMermaid(parseMermaid(source))).violations, []);
});

test("label banks use physical ranks after subgraphs move apart", () => {
  const source = `flowchart LR
    subgraph A[First group]
      S["Service<br>Authorization and billing<br>Credentials"] -- Authorize --> B[Billing endpoint]
      S -- "Run with limit<br>No credentials" --> W["Worker<br>Isolated sandbox"]
      W -- Usage --> S
      S -- Capture --> B
    end
    subgraph X[Second group]
      T["Another worker<br>Different placement"] -- "Submit work<br>Wait for completion" --> U[Other endpoint]
    end`;
  const scene = layoutMermaid(parseMermaid(source));
  const labels = scene.edges.filter(e => e.from === "S").map(e => e.labelPill!);
  const centers = labels.map(p => p.x + p.width / 2);
  assert.ok(Math.max(...centers) - Math.min(...centers) <= 0.5);
});

test("group headings stay inside their frame and clear of incoming connectors", () => {
  const scene = layoutMermaid(parseMermaid(`flowchart TD
    subgraph G[Shared environment database server]
      A[Database A]
      B[Database B]
    end
    X[Environment A] --> A
    Y[Environment B] --> B`));
  const group = scene.groups[0]!;
  assert.ok(group.label.x >= group.x + 8);
  assert.ok(group.label.x + group.label.width <= group.x + group.width - 8);
  for (const edge of scene.edges) for (let i = 1; i < edge.points.length; i++) {
    const a = edge.points[i - 1]!, b = edge.points[i]!;
    assert.ok(!(a.x === b.x && Math.min(a.y, b.y) < group.y + group.headerHeight && Math.max(a.y, b.y) > group.y
      && a.x > group.label.x - 8 && a.x < group.label.x + group.label.width + 8));
  }
});
