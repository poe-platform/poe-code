import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";
test("bounds ranks, pixel allocation and Cartesian edge expansion before output", async () => {
  const limits = settings({ limits: { maxPixels: 1 } });
  await expect(renderGraph("digraph { a -> b }", "png", "dot", {}, limits)).rejects.toThrow(
    "pixel limit"
  );
  await expect(
    renderGraph("digraph { a -> b }", "svg", "dot", { edge: { minlen: "1000000000" } }, limits)
  ).rejects.toThrow("layout cost");
  await expect(
    renderGraph(
      "digraph { {a;b} -> {c;d} }",
      "svg",
      "dot",
      {},
      settings({ limits: { maxEdges: 3 } })
    )
  ).rejects.toThrow("edge limit");
});
test("spring layout keeps a three-node path compact", async () => {
  const graph = JSON.parse(
    new TextDecoder().decode(
      await renderGraph("digraph { a -> b -> c }", "json", "neato", {}, settings({}))
    )
  );
  expect(graph.width).toBeLessThan(500);
  expect(graph.height).toBeLessThan(500);
});

test("reads and publishes graph files through native filesystem handles", async () => {
  const { createMemoryFileSystem } = await import("@poe-code/safe-fs");
  const { createCommandArguments } = await import("safe-bash-contracts");
  const { inputReader, output } = await import("./index.js");
  const memory = createMemoryFileSystem();
  await memory.mkdir("/work");
  await memory.writeFile("/work/input.dot", new TextEncoder().encode("digraph { a -> b }"));
  const context = {
    command: "dot", args: createCommandArguments([]).args, cwd: "/work", env: {}, fs: memory.fuse!,
    signal: new AbortController().signal, stdin: [], stdout: { async write() {} }, stderr: { async write() {} }
  };
  expect(await inputReader(context, settings({}))("input.dot")).toBe("digraph { a -> b }");
  await output(context, new TextEncoder().encode("rendered"), "output.svg", settings({}));
  expect(await memory.readFile("/work/output.svg")).toEqual(new TextEncoder().encode("rendered"));
});

test("traverses symlink parents when reading and publishing graph files", async () => {
  const { createMemoryFileSystem } = await import("@poe-code/safe-fs");
  const { createCommandArguments } = await import("safe-bash-contracts");
  const { inputReader, output } = await import("./index.js");
  const memory = createMemoryFileSystem();
  await memory.mkdir("/work");
  await memory.mkdir("/elsewhere/child", { recursive: true });
  await memory.symlink("/elsewhere/child", "/work/link");
  await memory.writeFile("/elsewhere/input.dot", new TextEncoder().encode("digraph { a }"));
  const context = { command: "dot", args: createCommandArguments([]).args, cwd: "/work", env: {}, fs: memory.fuse!, signal: new AbortController().signal, stdin: [], stdout: { async write() {} }, stderr: { async write() {} } };
  expect(await inputReader(context, settings({}))("link/../input.dot")).toBe("digraph { a }");
  await output(context, new TextEncoder().encode("rendered"), "link/../output.svg", settings({}));
  expect(await memory.readFile("/elsewhere/output.svg")).toEqual(new TextEncoder().encode("rendered"));
});
