import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test, vi } from "vitest";
import { layoutCommand, renderGraph, settings } from "./index.js";

const work = vi.hoisted(() => ({ phase: "command", calls: 0 }));
vi.mock("@poe-code/graphviz-ast", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/graphviz-ast")>();
  return {
    ...actual,
    *parseDotGraphs(...args: Parameters<typeof actual.parseDotGraphs>) {
      const graphs = actual.parseDotGraphs(...args);
      while (true) {
        work.phase = "parse";
        let next: ReturnType<typeof graphs.next>;
        try { next = graphs.next(); } finally { work.phase = "command"; }
        if (next.done) return;
        yield next.value;
      }
    },
    layoutGraph(...args: Parameters<typeof actual.layoutGraph>) {
      work.phase = "layout";
      try { return actual.layoutGraph(...args); } finally { work.phase = "command"; }
    },
    renderSvg(...args: Parameters<typeof actual.renderSvg>) {
      work.phase = "svg";
      try { return actual.renderSvg(...args); } finally { work.phase = "command"; }
    }
  };
});
vi.mock("@poe-code/image-ast", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/image-ast")>();
  return { ...actual, default: (...args: Parameters<typeof actual.default>) => {
    const image = actual.default(...args);
    return { metadata: () => image.metadata(), toFormat: (...format: Parameters<typeof image.toFormat>) => {
      const converted = image.toFormat(...format);
      return { toBuffer: async () => {
        work.phase = "raster";
        try { return await converted.toBuffer(); } finally { work.phase = "command"; }
      } };
    } };
  } };
});

async function run(format: string, checkBudget: () => void) {
  work.phase = "command";
  work.calls = 0;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.dot", new TextEncoder().encode("digraph { a -> b }"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("existing output"));
  const stdout = { write: vi.fn() }, stderr = { write: vi.fn() };
  const result = layoutCommand("dot", {}).execute({
    command: "dot", args: createCommandArguments([`-T${format}`, "/in.dot", "-o", "/out"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout, stderr, checkBudget
  });
  return { fs, stdout, stderr, result };
}

test.each(["svg", "png"])("%s preserves any immediate owner refusal", async format => {
  const reason = new RangeError("owner declined cpu");
  const { fs, stdout, stderr, result } = await run(format, () => { throw reason; });
  await expect(result).rejects.toBe(reason);
  expect(stdout.write).not.toHaveBeenCalled();
  expect(stderr.write).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out"))).toBe("existing output");
});

test.each([
  ["svg", "parse"], ["svg", "layout"], ["svg", "svg"],
  ["png", "parse"], ["png", "layout"], ["png", "svg"], ["png", "raster"]
])("%s stops during %s before publishing", async (format, phase) => {
  const reason = new SyntaxError("owner declined cpu");
  const { fs, stdout, stderr, result } = await run(format, () => {
    if (work.phase === phase && ++work.calls === 2) throw reason;
  });
  await expect(result).rejects.toBe(reason);
  expect(work.calls).toBe(2);
  expect(stdout.write).not.toHaveBeenCalled();
  expect(stderr.write).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out"))).toBe("existing output");
});

test.each(["svg", "png"])("%s still renders for a permissive owner", async format => {
  const phases = new Map<string, number>();
  const { fs, result } = await run(format, () => { phases.set(work.phase, (phases.get(work.phase) ?? 0) + 1); });
  expect(await result).toEqual({ exitCode: 0 });
  const bytes = await readFuseFile(fs, "/out");
  if (format === "svg") expect(new TextDecoder().decode(bytes)).toContain("<svg");
  else expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const phase of ["parse", "layout", "svg", ...(format === "png" ? ["raster"] : [])])
    expect(phases.has(phase), phase).toBe(true);
  if (format === "png") expect(phases.get("raster")).toBeGreaterThan(10);
});


test("public rendering preserves a primitive owner refusal during layout", async () => {
  work.phase = "command";
  await expect(renderGraph("digraph { a -> b }", "svg", "dot", {
    checkBudget() { if (work.phase === "layout") throw undefined; }
  }, settings({}))).rejects.toBeUndefined();
});
