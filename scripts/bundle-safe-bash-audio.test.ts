import { it, expect } from "vitest";
import { build } from "esbuild";
import { manifest, publishedEntry, publishedOptions } from "./safe-bash-published.fixture.js";

it.each(["browser", "workerd"])("ships public entrypoints and their complete installed graph in %s", async condition => {
  const entries = ["./commands/audio","./commands/ffprobe","./commands/sox","./commands/soxi","./audio-ast"].map(route => publishedEntry(manifest.name, route, condition));
  const result = await build({ ...publishedOptions(condition), entryPoints: entries });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect(imports.filter(entry => entry.external)).toEqual([]);
  expect(Object.values(result.metafile!.outputs).filter(output => output.entryPoint)).toHaveLength(entries.length);
  expect(Object.keys(result.metafile!.inputs).filter(input => input.includes("/src/"))).toEqual([]);
});
