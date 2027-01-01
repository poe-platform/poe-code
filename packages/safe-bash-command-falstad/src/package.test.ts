import { build } from "esbuild";
import { expect, test } from "vitest";

// The shell consumes this plugin; importing the shell back creates a package cycle.
test("the command entry depends on standalone contracts, not the shell", async () => {
  const result = await build({
    entryPoints: [new URL("./index.ts", import.meta.url).pathname],
    bundle: true, packages: "external", format: "esm", write: false, metafile: true
  });
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports.map(entry => entry.path));
  expect(imports.some(path => path.startsWith("@poe-platform/safe-bash/"))).toBe(false);
  expect(imports).toContain("safe-bash-contracts");
  expect(imports).toContain("@poe-code/safe-fs/runtime-core");
});
