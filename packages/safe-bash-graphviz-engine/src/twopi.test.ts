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
