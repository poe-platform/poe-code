import { expect, test } from "vitest";
import { layoutGraph, parseDot } from "./index.js";

test("HTML ports follow the measured columns below a spanning header", () => {
  const graph = layoutGraph(parseDot(`digraph {
    node [shape=plain]; T [label=<<TABLE><TR><TD COLSPAN="2">Session and identity</TD></TR>
    <TR><TD PORT="x">user_id</TD><TD PORT="y"><I>issued_at</I></TD></TR></TABLE>>];
    T:x -> Users; T:y -> Clock; Users -> Clock
  }`));
  const table = graph.nodes[0]!;
  expect(Object.keys(table.ports)).toEqual(["x", "y"]);
  for (const [i, name] of ["x", "y"].entries()) {
    const cell = table.ports[name]!;
    const tip = graph.edges[i]!.points[0]!;
    expect(tip.x).toBeCloseTo(cell.x);
    expect(tip.y).toBeCloseTo(cell.y + cell.height / 2);
    expect(tip.y).toBeCloseTo(table.y + table.height / 2 - 3);
  }
  expect(table.ports.x!.x).toBeLessThan(table.ports.y!.x);
});

test("Mrecord routes reach exposed fields and clear the adjacent field", () => {
  const graph = layoutGraph(parseDot(`digraph {
    rankdir=LR; node [shape=Mrecord]; A[label="{Frame|{<a>header|<b>payload|<c>CRC}}"];
    B[label="{<x>Check|<y>Decode}"]; A:a->B:x; A:b->B:y; A:c->B:x [style=dashed]; B:y->Sink [label="ok"]
  }`));
  const [a, b] = graph.nodes;
  for (const [i, name] of ["a", "b", "c"].entries()) {
    const points = graph.edges[i]!.points;
    expect(points[0]!.x).toBeCloseTo(a!.x + a!.width / 2);
    expect(points[0]!.y).toBeCloseTo(a!.ports[name]!.y);
    const tip = points.at(-1)!;
    const previous = points.at(-2)!;
    if (i === 1) {
      expect(tip.x).toBeCloseTo(b!.ports.y!.x);
      expect(Math.abs(tip.y - b!.y)).toBeCloseTo(b!.height / 2);
      expect(Math.abs(previous.y - b!.y)).toBeGreaterThan(b!.height / 2 + 10);
      expect(previous.x).toBeCloseTo(tip.x);
    } else {
      expect(tip.x).toBeCloseTo(b!.x - b!.width / 2);
      expect(previous.x).toBeLessThan(tip.x - 10);
    }
  }
  expect(graph.edges[0]!.points.at(-1)!.y).toBeLessThan(graph.edges[2]!.points.at(-1)!.y);
});

test("a bidirectional claim tail clears the returning reset arrow", () => {
  const graph = layoutGraph(parseDot(`digraph {
    rankdir=LR; node[shape=box,style="rounded,filled"];
    Idle->Busy [dir=both,arrowtail=odot,arrowhead=vee,label="claim"];
    Busy->Busy [label="retry",style=dotted]; Busy->Done [arrowhead=diamond,label="commit"];
    Done->Idle [constraint=false,label="reset",style=dashed]
  }`));
  const claim = graph.edges[0]!.points[0]!;
  const reset = graph.edges[3]!.points.at(-1)!;
  expect(claim.x).toBeCloseTo(reset.x);
  expect(reset.y - claim.y).toBeGreaterThan(10);
});

test("HTML row spans preserve explicit compass and unclipped center anchors", () => {
  const graph = layoutGraph(parseDot(`digraph {
    T [shape=plain,label=<<TABLE><TR><TD ROWSPAN="2" PORT="p">T</TD><TD>a</TD></TR>
      <TR><TD>b</TD></TR></TABLE>>];
    T:p:w -> A; T -> B [tailport=p,tailclip=false]
  }`));
  const table = graph.nodes[0]!;
  const cell = table.ports.p!;
  expect(cell.height).toBeCloseTo(table.height - 6);
  expect(graph.edges[0]!.points[0]!.x).toBeCloseTo(cell.x - cell.width / 2);
  expect(graph.edges[0]!.points[0]!.y).toBeCloseTo(cell.y);
  expect(graph.edges[1]!.points[0]!.x).toBeCloseTo(cell.x);
  expect(graph.edges[1]!.points[0]!.y).toBeCloseTo(cell.y);
});
