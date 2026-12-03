import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutMermaid } from "./layout.js";
import { parseMermaid } from "./parser.js";
import { verifySceneGeometry } from "./geometry.js";

test("converging branches occupy adjacent ranks even when their input chains differ", () => {
  for (const direction of ["LR", "RL", "TD", "BT"]) {
    for (const declarations of ["A; B; Q; W; P; G; V; D; C", "C; D; V; G; P; W; Q; B; A"]) {
      const scene = layoutMermaid(parseMermaid(`flowchart ${direction}\n${declarations}\nA --> P\nB --> P\nQ --> W\nW <--> C\nW --> P\nP --> G\nG --> V\nG <--> D`));
      const horizontal = direction === "LR" || direction === "RL";
      const position = (id: string): number => {
        const node = scene.nodes.find(n => n.id === id)!;
        return horizontal ? node.x + node.width / 2 : node.y + node.height / 2;
      };
      assert.equal(position("A"), position("W"), `${direction}: source A is stranded before the worker rank`);
      assert.equal(position("B"), position("W"));
      assert.deepEqual(verifySceneGeometry(scene).violations, []);
    }
  }
});

test("parallel host pipelines align at their shared destinations", () => {
  for (const direction of ["LR", "RL", "TD", "BT"]) {
    const scene = layoutMermaid(parseMermaid(`flowchart ${direction}\nE --> S\nS --> PS\nW --> PW\nPS --> V\nPW --> V\nPS <--> D\nPW <--> D\nW <--> A`));
    const center = (id: string): number => {
      const n = scene.nodes.find(n => n.id === id)!;
      return direction === "LR" || direction === "RL" ? n.x + n.width / 2 : n.y + n.height / 2;
    };
    assert.equal(center("PS"), center("PW"));
    assert.equal(center("S"), center("W"));
    assert.deepEqual(verifySceneGeometry(scene).violations, []);
  }
});

test("compacted branches keep long edge labels clear of adjacent arrivals", () => {
  for (const direction of ["LR", "RL", "TD", "BT"]) {
    const source = `flowchart ${direction}
A["Interactive server\nConfigured in deployment settings"] -->|"interactive prototype HTTP"| P["Request proxy service"]
B["Session transport caller\nActivation unverified"] -->|"SESSION_TRANSPORT + usage authorization"| P
Q["Inference queue"] --> W["Optional durable worker\nNot enabled by deployment defaults"]
W <-->|"claims / heartbeat / progress / results"| C["Task coordinator"]
W -->|"Private transport: service or direct-user"| P
P --> G["Validation / routes / spend gate / gateways"]
G -->|"provider network calls"| V["Providers / configured gateways"]
G <-->|"network"| D["Catalog / calibration / billing"]`;
    const scene = layoutMermaid(parseMermaid(source));
    assert.deepEqual(verifySceneGeometry(scene).violations, [], direction);
  }
});

test("rank compaction minimizes edge spans for every four-node DAG", async () => {
  const { compactRanksSteps } = await import("./layout/ranks.js");
  const { MermaidBudget, defaultMermaidLimits } = await import("./contracts.js");
  assert.throws(() => [...compactRanksSteps(new Map([["A", 0], ["B", 1]]), [{ from: "A", to: "B" }], new MermaidBudget({ ...defaultMermaidLimits, maxWork: 0 }))], /work budget/);
  const possible = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]] as const;
  for (let mask = 0; mask < 64; mask++) {
    const arcs = possible.filter((_, i) => mask & (1 << i));
    const initial = [0, 0, 0, 0];
    for (const [a, b] of arcs) initial[b] = Math.max(initial[b]!, initial[a]! + 1);
    const ranks = new Map(initial.map((r, i) => [String(i), r]));
    for (const ignored of compactRanksSteps(ranks, arcs.map(([a, b]) => ({ from: String(a), to: String(b) })), new MermaidBudget())) { /* drain */ }
    let optimum = Infinity;
    for (let candidate = 0; candidate < 256; candidate++) {
      const r = Array.from({ length: 4 }, (_, i) => (candidate >> (i * 2)) & 3);
      if (arcs.every(([a, b]) => r[b]! > r[a]!)) optimum = Math.min(optimum, arcs.reduce((sum, [a, b]) => sum + r[b]! - r[a]!, 0));
    }
    assert.ok(arcs.every(([a, b]) => ranks.get(String(b))! > ranks.get(String(a))!));
    assert.equal(arcs.reduce((sum, [a, b]) => sum + ranks.get(String(b))! - ranks.get(String(a))!, 0), optimum, `DAG ${mask}`);
  }
});
