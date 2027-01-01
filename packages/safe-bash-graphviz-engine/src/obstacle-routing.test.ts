import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

async function diagram(engine: string, body: string) {
  const svg = new TextDecoder().decode(
    await renderGraph(
      `digraph G { graph[pad=0.25]; node[style=filled]; ${body} }`,
      "svg",
      engine,
      {},
      settings({})
    )
  );
  return {
    path(from: string, to: string) {
      return svg.split(`<title>${from}-&gt;${to}</title>`)[1]!.match(/ d="([^"]+)"/)![1]!;
    },
    label(text: string) {
      const match = svg.match(new RegExp(`<text [^>]* x="([^"]+)" y="([^"]+)"[^>]*>${text}</text>`))!;
      return { x: Number(match[1]), y: Number(match[2]) - 4.9 };
    }
  };
}

function samples(path: string) {
  expect(path).toMatch(/^M[\d.,L]+$/);
  const points = path
    .slice(1)
    .split("L")
    .map((pair) => pair.split(",").map(Number));
  return points.slice(1).flatMap(([x, y], i) => {
    const [a, b] = points[i]!;
    return Array.from({ length: 101 }, (_, j) => ({
      x: a! + ((x! - a!) * j) / 100,
      y: b! + ((y! - b!) * j) / 100
    }));
  });
}

test("osage routes F to I past IO and the packed nodes", async () => {
  const g = await diagram(
    "osage",
    'packmode="array_u2"; subgraph cluster_A {label="Compute"; A;B;C;D} subgraph cluster_B {label="IO"; E;F} subgraph cluster_C {label="Cache";G;H;I} A->E; F->I; G->C'
  );
  const route = samples(g.path("F", "I"));
  for (const name of ["IO", "A", "B", "C", "G", "E"]) {
    const p = g.label(name);
    expect(
      route.some(
        (q) =>
          Math.abs(q.x - p.x) < (name === "IO" ? 8 : 27) && Math.abs(q.y - p.y) < (name === "IO" ? 9 : 23)
      ),
      name
    ).toBe(false);
  }
});

test("neato keeps span beside the detour around C and E", async () => {
  const g = await diagram(
    "neato",
    'start=42; overlap=false; A->B->C->D->A; E->F->G->H->E; A->E; B->F; C->G; D->H; A->G [label="span",len=3]'
  );
  const route = samples(g.path("A", "G"));
  for (const name of ["C", "E"]) {
    const p = g.label(name);
    expect(route.some((q) => Math.abs(q.x - p.x) < 27 && Math.abs(q.y - p.y) < 23)).toBe(false);
  }
  const label = g.label("span");
  expect(Math.min(...route.map((p) => Math.hypot(p.x - label.x, p.y - label.y)))).toBeLessThan(24);
});

test("dot clears Private and centers TLS beside the clipped crossing", async () => {
  const g = await diagram(
    "dot",
    'compound=true; subgraph cluster_A {label="West";subgraph cluster_B {label="Private";Auth->Keys} Proxy->Auth} subgraph cluster_C {label="East"; Bus->Store} Keys->Bus [ltail=cluster_A,lhead=cluster_C,label="TLS"]; Store->Proxy [constraint=false,style=dashed]'
  );
  const title = g.label("Private");
  expect.soft(Math.abs(g.label("TLS").x - title.x)).toBeLessThan(24);
  expect(
    samples(g.path("Proxy", "Auth")).some((p) => Math.abs(p.x - title.x) < 22 && Math.abs(p.y - title.y) < 9)
  ).toBe(false);
});

test("osage leaves room for every outer stroke in a multirow array", async () => {
  const source = `digraph { packmode="array_u2"
    subgraph cluster_A { label="Production services"; pack=20; A }
    subgraph cluster_B { label="Queue"; pack=20; B; C }
    subgraph cluster_D { label="Storage"; pack=20; D }
    subgraph cluster_E { label="Gateway"; pack=20; E; F }
    subgraph cluster_G { label="Metrics"; pack=20; G }
  }`;
  const svg = new TextDecoder().decode(await renderGraph(source, "svg", "osage", {}, settings({})));
  const [, width, height] = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/)!;
  const frames = [
    ...svg.matchAll(/<rect fill="none"[^>]* x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)
  ];
  expect(frames).toHaveLength(5);
  for (const [, x, y, w, h] of frames) {
    expect(
      Math.min(
        Number(x),
        Number(y),
        Number(width) - Number(x) - Number(w),
        Number(height) - Number(y) - Number(h)
      )
    ).toBeGreaterThanOrEqual(3);
  }
});
