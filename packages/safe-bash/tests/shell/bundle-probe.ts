import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/** Compile in memory before starting the behavioral deadline in the child. */
export async function bundleProbe(entry: URL, target = "node22"): Promise<string> {
  const result = await build({
    entryPoints: [fileURLToPath(entry)], bundle: true, packages: "external", platform: "node",
    format: "esm", target, write: false, minify: true, keepNames: true,
  });
  return result.outputFiles[0]!.text;
}
