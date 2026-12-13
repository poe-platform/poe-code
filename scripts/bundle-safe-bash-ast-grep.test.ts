import path from "node:path";
import { it, expect } from "vitest";
import { build } from "esbuild";
import { packageRoot, manifest, publishedEntry, publishedOptions } from "./safe-bash-published.fixture.js";

it.each(["browser", "workerd"])("ships public entrypoints and their complete installed graph in %s", async condition => {
  const entries = ["./ast-grep","./commands/ast-grep","./ts-ast"].map(route => publishedEntry(manifest.name, route, condition));
  const result = await build({ ...publishedOptions(condition), entryPoints: entries });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect(imports.filter(entry => entry.external)).toEqual([]);
  expect(Object.values(result.metafile!.outputs).filter(output => output.entryPoint)).toHaveLength(entries.length);
  expect(Object.keys(result.metafile!.inputs).filter(input => input.includes("/src/"))).toEqual([]);
  for (const [route, names] of [
    ["./ts-ast", ["parseCode", "findMatches", "matchPattern"]],
    ["./ast-grep", ["astGrepCommands", "createAstGrepCommand", "createAstGrepCommands"]],
  ] satisfies [string, string[]][]) {
    const entry = path.relative(packageRoot, publishedEntry(manifest.name, route, condition));
    const output = Object.values(result.metafile!.outputs).find(output => output.entryPoint === entry)!;
    expect(output.exports).toEqual(expect.arrayContaining(names));
  }
});
