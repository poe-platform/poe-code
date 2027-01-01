import { expect, test } from "vitest";
import fixtures from "./fixtures/twopi-16.1.3.json" with { type: "json" };
import { renderGraph, settings } from "./index.js";

async function render(source: string, layout = "twopi") {
  return JSON.parse(new TextDecoder().decode(
    await renderGraph(source, "json", layout, {}, settings({}))
  )) as {
    objects?: { name: string; pos: string; width: string; height: string }[];
    edges?: { tail: number; head: number; pos: string }[];
  };
}

// Recorded original Graphviz 16.1.3 (C/WASM), never invoked by tests.
// Compare relative coordinates within components: canvas padding and component
// packing belong to the shared renderer, not the radial layout contract.
test.each(fixtures.cases)("twopi matches upstream $name geometry and structure", async (fixture) => {
  const graph = await render(fixture.source);
  const nodes = (graph.objects ?? []).filter(n => n.pos);
  expect(nodes.map(n => n.name)).toEqual(fixture.nodes.map(n => n.name));
  expect((graph.edges ?? []).map(e => [graph.objects![e.tail]!.name, graph.objects![e.head]!.name]))
    .toEqual(fixture.edges);
  const remaining = new Set(nodes.map(n => n.name));
  const boxes: { left: number; top: number; right: number; bottom: number }[] = [];
  while (remaining.size) {
    const first = remaining.values().next().value!;
    const component = [first];
    remaining.delete(first);
    for (const name of component)
      for (const [a, b] of fixture.edges) {
        const other = a === name ? b : b === name ? a : undefined;
        if (other !== undefined && remaining.delete(other)) component.push(other);
      }
    const actualOrigin = nodes.find(n => n.name === first)!.pos.split(",").map(Number);
    const expectedOrigin = fixture.nodes.find(n => n.name === first)!.pos;
    const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const name of component) {
      const node = nodes.find(n => n.name === name)!;
      const actual = node.pos.split(",").map(Number);
      const expected = fixture.nodes.find(n => n.name === name)!.pos;
      for (const axis of [0, 1])
        expect(Math.abs((actual[axis]! - actualOrigin[axis]!) -
          (expected[axis]! - expectedOrigin[axis]!))).toBeLessThan(0.02);
      box.left = Math.min(box.left, actual[0]! - Number(node.width) * 36);
      box.right = Math.max(box.right, actual[0]! + Number(node.width) * 36);
      box.top = Math.min(box.top, actual[1]! - Number(node.height) * 36);
      box.bottom = Math.max(box.bottom, actual[1]! + Number(node.height) * 36);
    }
    for (const other of boxes)
      expect(box.left >= other.right || box.right <= other.left ||
        box.top >= other.bottom || box.bottom <= other.top).toBe(true);
    boxes.push(box);
  }
  for (const edge of graph.edges ?? []) expect(edge.pos).toBeTruthy();
});

test("graph and default attributes select twopi with normal precedence", async () => {
  const source = fixtures.cases.find(c => c.name === "star")!.source;
  const expected = await render(source);
  expect(await render(source.replace("digraph G {", "digraph G { layout=twopi;"), "dot"))
    .toMatchObject({ objects: expected.objects });
  expect(await render(source, "dot")).not.toEqual(expected);
  expect(await render(source, "neato")).not.toEqual(expected);
});

test("twopi rejects a disconnected zero-weight spanning tree", async () => {
  await expect(render('graph { a -- b [weight=0] }')).rejects.toThrow(
    "twopi: weight=0 disconnects the layout tree"
  );
});

test("twopi respects layout, output and owner budgets", async () => {
  const source = fixtures.cases.find(c => c.name === "star")!.source;
  for (const limits of [{ maxLayoutCost: 1 }, { maxOutputBytes: 10 }])
    await expect(renderGraph(source, "json", "twopi", {}, settings({ limits })))
      .rejects.toThrow("limit exceeded");
  const reason = new Error("owner stopped");
  await expect(renderGraph(source, "json", "twopi", {
    checkBudget() { throw reason; }
  }, settings({}))).rejects.toBe(reason);
  await expect(renderGraph(source, "json", "twopi", {}, settings({}),
    undefined, false, 0, -1, () => { throw reason; })).rejects.toBe(reason);
});

test("twopi command selectors agree and failures preserve output files", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { readFuseFile, writeFuseFile } = await import("@poe-code/safe-fs/runtime-core");
  const { createCommandArguments, toByteSource } = await import("safe-bash-contracts");
  const { layoutCommand } = await import("./index.js");
  const source = fixtures.cases.find(c => c.name === "star")!.source;
  const expected = await render(source);
  const fs = createMemoryFuseFileSystem();
  for (const args of [["-Ktwopi"], ["-K", "twopi"], ["-Glayout=twopi"]]) {
    let stdout = "", stderr = "";
    const context = {
      command: "dot", args: createCommandArguments([...args, "-Tjson"]).args,
      cwd: "/", env: {}, fs, stdin: toByteSource(source),
      signal: new AbortController().signal,
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    expect(await layoutCommand("dot", {}).execute(context), stderr).toEqual({ exitCode: 0 });
    expect(JSON.parse(stdout)).toMatchObject({ objects: expected.objects });
    await writeFuseFile(fs, "/out.json", new TextEncoder().encode("original"));
    context.args = createCommandArguments([...args, "-Tjson", "-o", "/out.json"]).args;
    context.stdin = toByteSource(source);
    expect(await layoutCommand("dot", { limits: { maxLayoutCost: 1 } }).execute(context))
      .toEqual({ exitCode: 1 });
    expect(new TextDecoder().decode(await readFuseFile(fs, "/out.json"))).toBe("original");
  }
});

test.each(["false", "0"])("twopi overlap=%s separates wide nodes without changing ring angles", async (overlap) => {
  const source = `graph { ranksep=.1; node[shape=box,width=2,height=1]; a--b; a--c; a--d; e--f; }`;
  const baseline = (await render(source)).objects!.filter(n => n.pos);
  const nodes = (await render(source.replace('ranksep=.1;', `ranksep=.1; overlap=${overlap};`))).objects!.filter(n => n.pos);
  const positions = nodes.map(n => n.pos.split(',').map(Number));
  for (let i = 0; i < nodes.length; i++) for (let j = 0; j < i; j++) {
    expect(Math.abs(positions[i]![0]! - positions[j]![0]!) >= (Number(nodes[i]!.width) + Number(nodes[j]!.width)) * 36 ||
      Math.abs(positions[i]![1]! - positions[j]![1]!) >= (Number(nodes[i]!.height) + Number(nodes[j]!.height)) * 36).toBe(true);
  }
  const before = baseline.map(n => n.pos.split(',').map(Number));
  for (let i = 1; i < 4; i++) {
    const a = [before[i]![0]! - before[0]![0]!, before[i]![1]! - before[0]![1]!];
    const b = [positions[i]![0]! - positions[0]![0]!, positions[i]![1]! - positions[0]![1]!];
    expect(Math.atan2(b[1]!, b[0]!)).toBeCloseTo(Math.atan2(a[1]!, a[0]!), 3);
  }
  expect((await render(source.replace('ranksep=.1;', 'ranksep=.1; overlap=true;'))).objects).toEqual(baseline);
});

test("twopi overlap=false separates nodes even with zero rank spacing", async () => {
  const nodes = (await render('graph {ranksep=0;overlap=false;a--b}')).objects!.filter(n => n.pos);
  const [a, b] = nodes.map(n => n.pos.split(',').map(Number));
  expect(Math.abs(a![0]! - b![0]!) >= (Number(nodes[0]!.width) + Number(nodes[1]!.width)) * 36 ||
    Math.abs(a![1]! - b![1]!) >= (Number(nodes[0]!.height) + Number(nodes[1]!.height)) * 36).toBe(true);
});
