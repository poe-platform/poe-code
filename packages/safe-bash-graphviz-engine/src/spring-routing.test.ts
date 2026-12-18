import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test("spring output keeps explicit compass attachments", async () => {
  const render = async (source: string) =>
    JSON.parse(
      new TextDecoder().decode(await renderGraph(source, "json", "neato", {}, settings({})))
    );
  const north = await render("graph { a:n -- b:s }");
  const south = await render("graph { a:s -- b:n }");
  expect(north.edges[0].pos).not.toBe(south.edges[0].pos);
});

test("neato publishes routed geometry and preserves output on layout-budget failure", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { readFuseFile, writeFuseFile } = await import("@poe-code/safe-fs/core");
  const { createCommandArguments, toByteSource } = await import("safe-bash-contracts");
  const { layoutCommand } = await import("./index.js");
  const fs = createMemoryFuseFileSystem();
  let stdout = "",
    stderr = "";
  const source = `graph { label="${"W".repeat(100)}"; a:n -- b:s; a -- a [label=loop] }`;
  const context = {
    command: "neato",
    args: createCommandArguments(["-Tjson", "-o", "/graph.json"]).args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(source),
    stdout: {
      async write(bytes: Uint8Array) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: {
      async write(bytes: Uint8Array) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  };
  expect(await layoutCommand("neato", {}).execute(context)).toMatchObject({ exitCode: 0 });
  expect(stdout).toBe("");
  expect(stderr).toBe("");
  const result = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/graph.json")));
  expect(Number(result.bb.split(",")[2])).toBeGreaterThanOrEqual(100 * 14 * 0.944);
  expect(result.edges[1].lp).not.toBe(result.objects[0].pos);
  await writeFuseFile(fs, "/graph.json", new TextEncoder().encode("keep"));
  expect(
    await layoutCommand("neato", { limits: { maxLayoutCost: 1 } }).execute({
      ...context,
      stdin: toByteSource(source)
    })
  ).toMatchObject({ exitCode: 1 });
  expect(stderr).toContain("layout cost limit");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/graph.json"))).toBe("keep");
});
