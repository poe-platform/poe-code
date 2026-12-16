import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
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
  const [, , width, height] = graph.bb.split(",").map(Number);
  expect(width).toBeLessThan(500);
  expect(height).toBeLessThan(500);
});

test("reads and publishes graph files through native filesystem handles", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { createCommandArguments, toByteSource } = await import("safe-bash-contracts");
  const { inputReader, output } = await import("./index.js");
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work");
  await writeFuseFile(memory, "/work/input.dot", new TextEncoder().encode("digraph { a -> b }"));
  const context = {
    command: "dot", args: createCommandArguments([]).args, cwd: "/work", env: {}, fs: memory,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
  };
  expect(await inputReader(context, settings({}))("input.dot")).toBe("digraph { a -> b }");
  await output(context, new TextEncoder().encode("rendered"), "output.svg", settings({}));
  expect(await readFuseFile(memory, "/work/output.svg")).toEqual(new TextEncoder().encode("rendered"));
});

test("traverses symlink parents when reading and publishing graph files", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { createCommandArguments, toByteSource } = await import("safe-bash-contracts");
  const { inputReader, output } = await import("./index.js");
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work");
  await mkdirFusePath(memory, "/elsewhere/child", { recursive: true });
  await symlinkFusePath(memory, "/elsewhere/child", "/work/link");
  await writeFuseFile(memory, "/elsewhere/input.dot", new TextEncoder().encode("digraph { a }"));
  const context = { command: "dot", args: createCommandArguments([]).args, cwd: "/work", env: {}, fs: memory, signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  expect(await inputReader(context, settings({}))("link/../input.dot")).toBe("digraph { a }");
  await output(context, new TextEncoder().encode("rendered"), "link/../output.svg", settings({}));
  expect(await readFuseFile(memory, "/elsewhere/output.svg")).toEqual(new TextEncoder().encode("rendered"));
});
