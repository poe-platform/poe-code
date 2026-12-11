import { build } from "esbuild";
import { expect, it } from "vitest";
import { packageRoot, publishedOptions } from "./safe-bash-published.fixture.js";

it.each(["browser", "workerd"])("resolves conditional runtime imports in the published Node adapter under %s", async condition => {
  const result = await build({ ...publishedOptions(condition), stdin: { resolveDir: packageRoot,
    contents: 'export { createNodeCommand } from "@poe-platform/safe-bash/commands/node";' } });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports).filter(edge => edge.external)).toEqual([]);
  expect(Object.keys(result.metafile!.inputs).filter(input => input.includes("/src/") && !input.includes("node_modules/"))).toEqual([]);
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.exports)).toContain("createNodeCommand");
});
