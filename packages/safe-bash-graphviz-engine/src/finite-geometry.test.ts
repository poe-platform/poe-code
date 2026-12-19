import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { layoutCommand, settings } from "./index.js";
import { renderGraph } from "./render.js";

test.each(["svg", "plain", "dot"])("dot rejects overflow without %s output", async (format) => {
  let stdout = "", stderr = "";
  const result = await layoutCommand("dot", {}).execute({
    command: "dot",
    args: createCommandArguments([`-T${format}`]).args,
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    stdin: toByteSource('digraph { a [width="1e308"] }'),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal
  });
  expect(result.exitCode).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toContain("DOT geometry must be finite");
});

test("finite large SVG attributes remain bounded by output and raster budgets", async () => {
  const source = 'digraph { a [penwidth="1e308"] }';
  const svg = new TextDecoder().decode(await renderGraph(source, "svg", "dot", {}, settings({})));
  expect(svg).toContain('stroke-width="1e+308"');
  expect(svg).not.toContain("Infinity");
  await expect(renderGraph(source, "svg", "dot", {}, settings({ limits: { maxOutputBytes: 64 } })))
    .rejects.toThrow("output byte limit exceeded");
  await expect(renderGraph('digraph { a [width="1e304"] }', "png", "dot", {}, settings({})))
    .rejects.toThrow("raster pixel limit exceeded");
});
