import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import recorded from "./fixtures/nop-16.1.3.json" with { type: "json" };
import { layoutCommand, renderGraph, settings } from "./index.js";

const work = vi.hoisted(() => ({ layouts: 0, active: false }));
vi.mock("@poe-code/graphviz-ast", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/graphviz-ast")>();
  return { ...actual, layoutGraph(...args: Parameters<typeof actual.layoutGraph>) {
    work.layouts++;
    work.active = true;
    try { return actual.layoutGraph(...args); } finally { work.active = false; }
  } };
});

const point = (value: string): number[] => value.split(",").map(Number);
const render = async (source: string, engine: string, invertY = false) =>
  JSON.parse(new TextDecoder().decode(await renderGraph(
    source, "json", engine, {}, settings({}), undefined, invertY
  )));

test.each(recorded.cases)("upstream $engine $name positions and structure", async record => {
  if (record.errors.length) {
    expect(record.errors[0]!.message).toContain("has no position");
    await expect(render(record.source, record.engine)).rejects.toThrow("requires pos");
    return;
  }
  const graph = await render(record.source, record.engine);
  const nodes = graph.objects ?? [];
  expect(nodes.map((node: { name: string }) => node.name)).toEqual(record.nodes.map(node => node.name));
  expect((graph.edges ?? []).map(({ tail, head }: { tail: number; head: number }) => ({ tail, head })))
    .toEqual(record.edges.map(({ tail, head }) => ({ tail, head })));
  if (!nodes.length) return;
  const origin = point(nodes[0].pos), reference = point(record.nodes[0]!.pos);
  record.nodes.forEach((node, index) => {
    expect(nodes[index]).toMatchObject({ width: node.width, height: node.height });
    point(node.pos).forEach((value, axis) => {
      expect(point(nodes[index].pos)[axis]! - origin[axis]!).toBeCloseTo(value - reference[axis]!, 3);
    });
  });
  if (record.name === "retained") {
    const curve = (value: string, offset: number[]) => value.split(" ").map(token => {
      const parts = token.split(",");
      const marker = parts.length === 3 ? parts.shift()! : "";
      return [marker, ...parts.map((value, axis) => Math.round((Number(value) - offset[axis]!) * 1000) / 1000)];
    });
    if (record.engine === "nop2") {
      const edge = record.edges[0]!;
      if (!("pos" in edge) || !("lp" in edge)) throw new Error("missing recorded edge geometry");
      expect(curve(graph.edges[0].pos, origin)).toEqual(curve(edge.pos, reference));
      point(edge.lp).forEach((value, axis) => {
        expect(point(graph.edges[0].lp)[axis]! - origin[axis]!).toBeCloseTo(value - reference[axis]!, 3);
      });
    } else {
      const retained = await render(record.source, "nop2");
      expect(curve(graph.edges[0].pos, origin)).not.toEqual(curve(retained.edges[0].pos, point(retained.objects[0].pos)));
    }
  }
});

const source = 'digraph { a[pos="10,20"]; b[pos="110,70"]; a->b }';

test.each(["nop", "nop1", "nop2"])("%s selects supplied positions through command and graph attributes", async engine => {
  let stdout = "", stderr = "";
  const result = await layoutCommand("dot", {}).execute({
    command: "dot", args: createCommandArguments([`-K${engine}`, "-Tjson"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result).toEqual({ exitCode: 0 });
  expect(stderr).toBe("");
  const expected = await render(source, engine);
  expect(JSON.parse(stdout)).toEqual(expected);
  const selected = await render(source.replace("{", `{ layout=${engine};`), "dot");
  expect(selected.objects).toEqual(expected.objects);
  expect(selected.edges).toEqual(expected.edges);
});

test("nop2 ignores solver controls and input scale, retaining the input origin and y inversion", async () => {
  const input = source.replace("{", "{ notranslate=true; maxiter=1000000000; inputscale=144; mode=unknown; start=unknown;");
  expect((await render(input, "nop2")).objects.map((node: { pos: string }) => node.pos)).toEqual(["10,20", "110,70"]);
  expect((await render(input, "nop2", true)).objects.map((node: { pos: string }) => node.pos)).toEqual(["10,-20", "110,-70"]);
});

test("nop modes preserve resource limits and unknown layout diagnostics", async () => {
  for (const limits of [{ maxNodes: 1 }, { maxEdges: 0 }, { maxLayoutCost: 1 }, { maxOutputBytes: 1 }]) {
    await expect(renderGraph(source, "json", "nop2", {}, settings({ limits }))).rejects.toThrow("limit exceeded");
  }
  const reason = new Error("owner refused work");
  await expect(renderGraph(source, "json", "nop2", { checkBudget() { throw reason; } }, settings({}))).rejects.toBe(reason);
  await expect(render(source, "nop3")).rejects.toThrow("unsupported layout: nop3");
});

test("nop2 observes the owner budget while placing retained geometry", async () => {
  work.layouts = 0;
  const reason = new Error("owner refused positioned layout");
  await expect(renderGraph(source, "json", "nop2", {
    checkBudget() { if (work.layouts === 2 && work.active) throw reason; }
  }, settings({}))).rejects.toBe(reason);
});

test("nop and nop1 can separate overlaps while nop2 keeps coincident positions", async () => {
  const input = 'graph { overlap=false; node[pos="0,0"]; a -- b }';
  const retained = await render(input, "nop2");
  expect(retained.objects[0].pos).toBe(retained.objects[1].pos);
  for (const engine of ["nop", "nop1"]) {
    const routed = await render(input, engine);
    expect(Math.abs(point(routed.objects[1].pos)[0]! - point(routed.objects[0].pos)[0]!)).toBeGreaterThan(54);
  }
});
