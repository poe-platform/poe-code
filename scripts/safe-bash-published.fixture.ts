import path from "node:path";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import type { BuildOptions } from "esbuild";
import { selectConditionalTarget } from "./package-export-target.mjs";

export const packageRoot = path.resolve(process.cwd(), "packages/safe-bash");
export const manifest = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));

export function installedPackage(name: string) {
  for (let directory = packageRoot; ; directory = path.dirname(directory)) {
    const candidate = path.join(directory, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) {
      const resolved = realpathSync(candidate);
      if (!resolved.split(path.sep).includes("node_modules")) throw new Error(`Expected installed published dependency: ${name} (${resolved})`);
      return candidate;
    }
    if (directory === process.cwd()) throw new Error(`Missing installed dependency: ${name}`);
  }
}

export function publishedEntry(name: string, route = ".", condition = "browser") {
  const directory = name === manifest.name ? packageRoot : installedPackage(name);
  const pkg = name === manifest.name ? manifest : JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  let target = pkg.exports?.[route];
  if (target === undefined) {
    for (const [pattern, value] of Object.entries(pkg.exports ?? {})) {
      if (!pattern.includes("*")) continue;
      const [prefix, suffix] = pattern.split("*");
      if (route.startsWith(prefix!) && route.endsWith(suffix!)) {
        const selected = selectConditionalTarget(value, new Set([condition, ...(condition === "node" ? [] : ["browser"]), "import", "default"]));
        target = typeof selected === "string" ? selected.replace("*", route.slice(prefix!.length, route.length - suffix!.length)) : selected;
        break;
      }
    }
  }
  const selected = selectConditionalTarget(target, new Set([condition, ...(condition === "node" ? [] : ["browser"]), "import", "default"]));
  if (typeof selected !== "string") throw new Error(`Unavailable ${condition} export: ${name} ${route}`);
  const filename = path.resolve(directory, selected);
  if (!existsSync(filename)) throw new Error(`Missing published export: ${filename}`);
  return filename;
}

export function publishedOptions(condition = "browser"): BuildOptions {
  return {
    absWorkingDir: packageRoot, bundle: true, write: false, metafile: true,
    platform: "browser", conditions: [condition], format: "esm", target: "es2022",
    loader: { ".wasm": "copy" }, outdir: path.join(process.cwd(), "out/safe-bash-script-consumer"),
    plugins: [{ name: "selected-safe-bash-exports", setup(builder) {
      builder.onResolve({ filter: /^@poe-platform\/safe-bash(?:\/.*)?$/ }, args => {
        if (args.pluginData?.selectedSelf) return undefined;
        return builder.resolve(args.path, { resolveDir: packageRoot, kind: args.kind, pluginData: { selectedSelf: true } });
      });
    } }],
  };
}
