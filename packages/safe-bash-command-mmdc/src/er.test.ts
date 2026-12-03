import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  layoutMermaid,
  parseMermaid,
  renderMermaidPng,
  renderMermaidSvg,
  verifySceneGeometry
} from "./index.js";

export const ER_FIXTURES: Record<string, string> = {
  "er-entities-attributes": `erDiagram
    CUSTOMER {
        string id PK
        string email UK
        string full_name
    }
    ORDER {
        string id PK
        string customer_id FK
        string status
    }
    CUSTOMER ||--o{ ORDER : places`,
  "er-crows-foot-cardinalities-labels": `erDiagram
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--|{ LINE_ITEM : contains
    ORDER |o..|| INVOICE : generates
    PRODUCT }o--o{ TAG : categorized_by`
};

describe("erDiagram parser, layout, and geometry invariants", () => {
  for (const [name, source] of Object.entries(ER_FIXTURES)) {
    it(`parses, lays out, and satisfies all geometric invariants for ${name}`, () => {
      const doc = parseMermaid(source);
      assert.equal(doc.family, "er");
      for (const mode of ["light", "dark"] as const) {
        const scene = layoutMermaid(doc, { theme: mode });
        const check = verifySceneGeometry(scene);
        assert.equal(
          check.ok,
          true,
          `Geometry violations for ${name} (${mode}): ${check.violations.join("; ")}`
        );
        const svgRes = renderMermaidSvg(source, { theme: mode });
        assert.ok(svgRes.svg.includes("<svg"));
        const pngRes = renderMermaidPng(source, { theme: mode, scale: 2 });
        assert.ok(pngRes.png.byteLength > 100);
      }
    });
  }
});

it("routes converging entity relationships without avoidable crossings", () => {
  const source = `erDiagram
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--|{ LINE_ITEM : contains
    PRODUCT ||--o{ LINE_ITEM : appears_in
    CUSTOMER {
      string id PK
      string name
    }
    ORDER {
      string id PK
      string customer_id FK
    }
    LINE_ITEM {
      string order_id FK
      string product_id FK
      int quantity
    }
    PRODUCT {
      string id PK
      string name
    }`;
  for (const direction of ["TD", "BT", "LR", "RL"] as const) {
    const scene = layoutMermaid({ ...parseMermaid(source), direction });
    for (const [i, edge] of scene.edges.entries()) for (const other of scene.edges.slice(i + 1)) {
      for (let a = 1; a < edge.points.length; a++) for (let b = 1; b < other.points.length; b++) {
        const p = edge.points[a - 1]!, q = edge.points[a]!, r = other.points[b - 1]!, s = other.points[b]!;
        const cross = (p.x === q.x && r.y === s.y && p.x > Math.min(r.x, s.x) && p.x < Math.max(r.x, s.x) && r.y > Math.min(p.y, q.y) && r.y < Math.max(p.y, q.y))
          || (p.y === q.y && r.x === s.x && r.x > Math.min(p.x, q.x) && r.x < Math.max(p.x, q.x) && p.y > Math.min(r.y, s.y) && p.y < Math.max(r.y, s.y));
        assert.equal(cross, false, `${direction}: ${edge.id} crosses ${other.id}`);
      }
    }
  }
});
