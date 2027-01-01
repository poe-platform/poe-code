import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand, renderGraph, settings } from "./index.js";
import reference from "./sfdp-reference.json" with { type: "json" };

async function render(source: string, layout = "sfdp", limits = {}) {
  return JSON.parse(
    new TextDecoder().decode(await renderGraph(source, "json", layout, {}, settings({ limits })))
  );
}
const distance = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);

test.each(reference.cases)(
  "sfdp preserves upstream $name structure and relative geometry",
  async (record) => {
    const graph = await render(record.source);
    const nodes = graph.objects ?? [];
    expect(nodes.map((n: { name: string }) => n.name)).toEqual(record.nodes.map((n) => n.name));
    expect(
      (graph.edges ?? []).map((e: { tail: number; head: number }) => [e.tail, e.head])
    ).toEqual(record.edges);
    const actual = nodes.map((n: { pos: string }) => n.pos.split(",").map(Number));
    expect(actual.flat().every(Number.isFinite)).toBe(true);
    // Force solvers may rotate, translate and scale. Compare distance ratios within
    // connected components, not a snapshot of one random seed's absolute canvas.
    if (record.edges.length && record.name !== "disconnected") {
      const scale = distance(actual[0]!, actual[1]!);
      const upstreamScale = distance(record.nodes[0]!.pos, record.nodes[1]!.pos);
      expect(scale).toBeGreaterThan(0);
      for (let i = 0; i < actual.length; i++)
        for (let j = 0; j < i; j++)
          expect(
            Math.abs(
              distance(actual[i]!, actual[j]!) / scale -
                distance(record.nodes[i]!.pos, record.nodes[j]!.pos) / upstreamScale
            )
          ).toBeLessThan(0.08);
    }
    if (record.name === "disconnected") {
      expect(distance(actual[0]!, actual[1]!)).toBeCloseTo(distance(actual[2]!, actual[3]!), 2);
      const bounds = (indices: number[]) => [
        Math.min(...indices.map((i) => actual[i]![0]! - 36)),
        Math.max(...indices.map((i) => actual[i]![0]! + 36)),
        Math.min(...indices.map((i) => actual[i]![1]! - 18)),
        Math.max(...indices.map((i) => actual[i]![1]! + 18))
      ];
      const groups = [[0, 1], [2, 3], [4]].map(bounds);
      for (let i = 0; i < groups.length; i++)
        for (let j = 0; j < i; j++) {
          const a = groups[i]!,
            b = groups[j]!;
          expect(a[1]! <= b[0]! || b[1]! <= a[0]! || a[3]! <= b[2]! || b[3]! <= a[2]!).toBe(true);
        }
    }
  }
);

test("sfdp uses its own layout and honors root selection", async () => {
  const source = reference.cases.find((c) => c.name === "triangle")!.source;
  const graph = await render(source);
  expect((await render(source.replace("graph {", "graph { layout=sfdp;"), "dot")).objects).toEqual(
    graph.objects
  );
  expect((await render(source, "dot")).objects).not.toEqual(graph.objects);
  expect((await render(source, "neato")).objects).not.toEqual(graph.objects);
});

test.each([
  ["dot", ["-Ksfdp", "-Tjson"]],
  ["neato", ["-K", "sfdp", "-Tjson"]]
])("%s selects sfdp", async (name, args) => {
  let stdout = "",
    stderr = "";
  const source =
    'digraph G { node [shape=box,fixedsize=true,width=1,height=.5,label=""]; a -> b; b -> c; }';
  const result = await layoutCommand(name, {}).execute({
    command: name,
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource(source),
    stdout: {
      async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: {
      async write(bytes) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  });
  expect(result, stderr).toEqual({ exitCode: 0 });
  expect(JSON.parse(stdout)).toEqual(await render(source));
});

test("sfdp bounds work and output and retains cancellation", async () => {
  await expect(render("graph { a -- b }", "sfdp", { maxNodes: 1 })).rejects.toThrow("node limit");
  await expect(render("graph { maxiter=1000000000; a -- b }")).rejects.toThrow("layout cost");
  await expect(render("graph { a -- b }", "sfdp", { maxOutputBytes: 10 })).rejects.toThrow();
  await expect(render("graph { a }", "unknown")).rejects.toThrow("unsupported layout: unknown");
  const reason = new Error("owner stopped");
  await expect(
    renderGraph(
      "graph { a -- b }",
      "json",
      "sfdp",
      {
        checkBudget() {
          throw reason;
        }
      },
      settings({})
    )
  ).rejects.toBe(reason);
});

test("sfdp K controls spring scale and overlap=false separates boxes", async () => {
  const pair = async (attributes: string) =>
    (await render(`graph { ${attributes}; a -- b }`)).objects.map((n: { pos: string }) =>
      n.pos.split(",").map(Number)
    );
  const small = await pair("K=1"),
    large = await pair("K=2");
  expect(distance(large[0], large[1]) / distance(small[0], small[1])).toBeCloseTo(2, 3);
  const separated = await pair("K=.01; overlap=false");
  expect(
    Math.abs(separated[0][0] - separated[1][0]) >= 54 ||
      Math.abs(separated[0][1] - separated[1][1]) >= 36
  ).toBe(true);
});

test.each([
  "K=0",
  "K=NaN",
  "repulsiveforce=-1",
  "levels=-1",
  "maxiter=-1",
  "maxiter=1.5",
  "start=bogus"
])("sfdp rejects invalid controls: %s", async (attributes) => {
  await expect(render(`graph { ${attributes}; a -- b }`)).rejects.toThrow("invalid sfdp");
});

test("sfdp coarsens and refines larger graphs reproducibly with bounded work", async () => {
  const ring = Array.from({ length: 12 }, (_, i) => `n${i} -- n${(i + 1) % 12}`).join(";");
  const source = `graph { start=7; ${ring} }`;
  const graph = await render(source);
  expect(graph).toEqual(await render(source));
  expect(graph.objects).toHaveLength(12);
  expect(
    graph.objects.every((n: { pos: string }) => n.pos.split(",").map(Number).every(Number.isFinite))
  ).toBe(true);
  expect(graph.objects).not.toEqual((await render(source.replace("start=7", "start=8"))).objects);
  expect(graph.objects).not.toEqual(
    (await render(source.replace("start=7", "start=7; levels=0"))).objects
  );
  await expect(render(source, "sfdp", { maxLayoutCost: 1000 })).rejects.toThrow("layout cost");
});

test.each(["canon", "dot_json", "xdot_json"])(
  "sfdp %s does not charge unused force iterations",
  async (format) => {
    await expect(
      renderGraph("graph { maxiter=1000000000; a -- b }", format, "sfdp", {}, settings({}))
    ).resolves.toBeInstanceOf(Uint8Array);
  }
);

test.each(["false", "0"])("sfdp overlap=%s separates mixed sizes and disconnected components", async (overlap) => {
  const source = `graph { K=.01; overlap=${overlap}; a[shape=box,width=3,height=1]; b[shape=record,label="left|right"]; c[shape=circle]; a--b--c--a; d--e; f; }`;
  const nodes = (await render(source)).objects as {pos: string; width: string; height: string}[];
  const positions = nodes.map(n => n.pos.split(',').map(Number));
  for (let i = 0; i < nodes.length; i++) for (let j = 0; j < i; j++)
    expect(Math.abs(positions[i]![0]! - positions[j]![0]!) >= (Number(nodes[i]!.width) + Number(nodes[j]!.width)) * 36 ||
      Math.abs(positions[i]![1]! - positions[j]![1]!) >= (Number(nodes[i]!.height) + Number(nodes[j]!.height)) * 36).toBe(true);
});
