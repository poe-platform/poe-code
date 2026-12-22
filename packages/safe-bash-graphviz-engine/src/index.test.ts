import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";
test("root and common share helpers and UsageError identity", async () => {
  const root = await import("./index.js");
  const common = await import("./common.js");
  for (const name of Object.keys(common) as (keyof typeof common)[]) {
    expect(root[name]).toBe(common[name]);
  }
  expect(new root.UsageError("invalid input")).toBeInstanceOf(common.UsageError);
});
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

test("dpi and size control raster pixels and admission before allocation", async () => {
  const pngSize = (bytes: Uint8Array) => {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return [data.getUint32(16), data.getUint32(20)];
  };
  const source = 'digraph { size="1,1!"; a -> b }';
  const normal = pngSize(await renderGraph(source, "png", "dot", {}, settings({})));
  const high = pngSize(await renderGraph(source, "png", "dot", { graph: { dpi: "192" } }, settings({})));
  expect(normal[1]).toBe(96);
  expect(high[1]).toBe(192);
  await expect(renderGraph(source, "png", "dot", { graph: { dpi: "192" } },
    settings({ limits: { maxPixels: 10000 } }))).rejects.toThrow("pixel limit");
  const plain = new TextDecoder().decode(await renderGraph('digraph { size="0.5,0.5"; a -> b }',
    "plain", "dot", {}, settings({})));
  expect(Number(plain.split(" ")[1])).toBeLessThan(1);
});
