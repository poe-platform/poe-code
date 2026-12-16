import assert from "node:assert/strict";
import { it } from "node:test";
import { parseMermaid, layoutMermaid, renderMermaidSvg, renderMermaidPng, verifySceneGeometry } from "./index.js";

// Mermaid flowchart syntax: https://mermaid.js.org/syntax/flowchart.html
it("accepts modern shape declarations, aliases, quoted labels and later updates", () => {
  const doc = parseMermaid(`flowchart LR
    A@{ shape: rect, label: "First, {step}" } --> B@{ shape: database }
    A@{ shape: rounded }
    B@{ label: "Saved" }
    C@{
      shape: doc,
      label: 'Report'
    }
  `);
  assert.deepEqual(doc.nodes.map(({ id, shape, label }) => ({ id, shape, label })), [
    { id: "A", shape: "rounded", label: "First, {step}" },
    { id: "B", shape: "cylinder", label: "Saved" },
    { id: "C", shape: "doc", label: "Report" }
  ]);
  assert.equal(doc.edges.length, 1);
});

it("recognizes the remaining legacy bracket shapes", () => {
  const doc = parseMermaid(String.raw`flowchart TB
    A>Flag]
    B[/Input/]
    C[\Output\]
    D[/Priority\]
    E[\Manual/]
    F(((Stop)))
    G[Ordinary]
  `);
  assert.deepEqual(doc.nodes.map(n => n.shape), ["odd", "lean-r", "lean-l", "trap-b", "trap-t", "dbl-circ", "rect"]);
  assert.deepEqual(doc.nodes.map(n => n.label), ["Flag", "Input", "Output", "Priority", "Manual", "Stop", "Ordinary"]);
});

it("renders modern silhouettes in SVG and raster output", () => {
  const names = ["notch-rect", "lin-rect", "fork", "hourglass", "brace", "brace-r", "braces", "bolt", "doc", "delay", "h-cyl", "lin-cyl", "curv-trap", "div-rect", "tri", "win-pane", "f-circ", "notch-pent", "flip-tri", "sl-rect", "docs", "st-rect", "bow-rect", "cross-circ", "tag-doc", "tag-rect", "flag", "lin-doc", "text"];
  for (const shape of names) {
    const source = `flowchart TB\nA@{ shape: ${shape}, label: "" }`;
    const svg = renderMermaidSvg(source).svg;
    assert.ok(svg.includes('data-id="A"'), shape);
    const png = renderMermaidPng(source, { scale: 0.25 });
    assert.ok(png.png.length > 0, shape);
  }
});

it("rejects malformed declarations and retains label and node limits", () => {
  for (const declaration of ["shape: imaginary", "shape: [rect]", "label: {}", "shape rect", "shape: rect, shape: circle"]) {
    assert.throws(() => parseMermaid(`flowchart TB\nA@{ ${declaration} }`));
  }
  assert.throws(() => parseMermaid('flowchart TB\nA@{ label: "<script>alert(1)</script>" }'), /active content/);
  assert.throws(() => parseMermaid('flowchart TB\nA@{ label: "too long" }', { limits: { maxLabelBytes: 3 } }), /label/i);
});

for (const direction of ["TB", "BT", "LR", "RL"] as const) {
  it(`honors isolated subgraph direction ${direction} within the opposite parent axis`, () => {
    const parent = direction === "TB" || direction === "BT" ? "LR" : "TB";
    const doc = parseMermaid(`flowchart ${parent}\nsubgraph s\ndirection ${direction}\nA --> B\nend\nC --> D`);
    assert.equal(doc.groups[0]?.direction, direction);
    const scene = layoutMermaid(doc);
    const a = scene.nodes.find(n => n.id === "A")!, b = scene.nodes.find(n => n.id === "B")!;
    if (direction === "TB") assert.ok(b.y > a.y + a.height);
    if (direction === "BT") assert.ok(a.y > b.y + b.height);
    if (direction === "LR") assert.ok(b.x > a.x + a.width);
    if (direction === "RL") assert.ok(a.x > b.x + b.width);
    const report = verifySceneGeometry(scene);
    assert.deepEqual(report.violations, []);
  });
}

it("inherits the parent direction when a subgraph member connects outside", () => {
  const scene = layoutMermaid(parseMermaid("flowchart LR\nsubgraph s\ndirection TB\nA --> B\nend\nB --> C"));
  const [a, b, c] = scene.nodes;
  assert.ok(a && b && c && a.x < b.x && b.x < c.x);
});

it("keeps slanted bracket endings local to each node in a chain", () => {
  const doc = parseMermaid(String.raw`flowchart LR; A[/Priority\] --> B[/Input/] --> C[\Manual/] --> D[\Output\]`);
  assert.deepEqual(doc.nodes.map(n => [n.shape, n.label]), [["trap-b", "Priority"], ["lean-r", "Input"], ["trap-t", "Manual"], ["lean-l", "Output"]]);
});

it("attaches edges to modern silhouettes in every direction", () => {
  for (const shape of ["doc", "lean-r", "trap-t", "tri", "dbl-circ", "h-cyl", "lin-cyl", "docs", "st-rect", "delay", "bow-rect"]) {
    for (const direction of ["TB", "BT", "LR", "RL"]) {
      const scene = layoutMermaid(parseMermaid(`flowchart ${direction}\nA --> B@{ shape: ${shape}, label: "Step" } --> C`));
      assert.deepEqual(verifySceneGeometry(scene).violations, [], `${shape} ${direction}`);
    }
  }
});

it("retains nested directions, styles, labels and edge routing", () => {
  const scene = layoutMermaid(parseMermaid(`flowchart LR
    subgraph outer
      direction TB
      subgraph inner
        direction RL
        A@{ shape: doc, label: "Report" } -->|save| B[(Database)]
      end
      C --> D
    end
    X --> Y
    style A fill:#abcdef
  `));
  const a = scene.nodes.find(n => n.id === "A")!, b = scene.nodes.find(n => n.id === "B")!;
  const c = scene.nodes.find(n => n.id === "C")!, d = scene.nodes.find(n => n.id === "D")!;
  assert.ok(a.x > b.x && c.y < d.y);
  assert.equal(a.fill, "#abcdef");
  assert.equal(a.lines[0]?.text, "Report");
  assert.ok(scene.edges.some(edge => edge.labelPill?.lines[0]?.text === "save"));
  assert.deepEqual(verifySceneGeometry(scene).violations, []);
});

it("draws the document wave and slanted corners instead of rectangular fallbacks", async () => {
  const { decodePngToRgba } = await import("./png.js");
  for (const [shape, sampleX, sampleY] of [["doc", 0.75, 0.94], ["lean-r", 0.04, 0.08]] as const) {
    const source = `flowchart TB\nA@{ shape: ${shape}, label: "" }\nstyle A fill:#00ff00,stroke:#000000`;
    const scene = layoutMermaid(parseMermaid(source));
    const node = scene.nodes[0]!;
    const svg = renderMermaidSvg(source).svg;
    const nodeSvg = svg.slice(svg.indexOf('data-id="A"'));
    assert.ok(nodeSvg.includes("<path"));
    assert.ok(!nodeSvg.includes("<rect"));
    const frame = decodePngToRgba(renderMermaidPng(source).png);
    const pixel = (x: number, y: number) => {
      const offset = (Math.floor(node.y + y * node.height) * frame.width + Math.floor(node.x + x * node.width)) * 4;
      return Array.from(frame.rgba.slice(offset, offset + 4));
    };
    assert.deepEqual(pixel(0.5, 0.5), [0, 255, 0, 255]);
    assert.deepEqual(pixel(sampleX, sampleY), [255, 255, 255, 255]);
  }
});

it("retains modern outlines and selectable labels in vector PDF output", async () => {
  const { PdfDocument } = await import("@poe-code/pdf-ast");
  const { renderMermaidPdf } = await import("./index.js");
  const page = PdfDocument.load(renderMermaidPdf('flowchart TB\nA@{ shape: doc, label: "Report" }', { pdfFit: true }).pdf).getPage(0);
  assert.ok(page.extractText().includes("Report"));
  assert.equal(page.getDisplayList().images.length, 0);
  assert.ok(page.getDisplayList().paths.some(path => path.segments.length > 20));
});
