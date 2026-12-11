import * as esbuild from "esbuild";
import path from "node:path";
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { copyTerminalPngAssets } from "../../terminal-pilot/scripts/build-assets.mjs";
import { resolveConsumerGraph } from "../../../scripts/bundle-graph.mjs";
import { canonicalFs } from "../../package-lint/dist/bundle-policy.js";

const { readdir, readFile, writeFile } = fs;

const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const rootDir = path.resolve(packageDir, "../..");
const srcDir = path.join(packageDir, "src");
const distDir = path.join(packageDir, "dist");

// Read workspace package names and create source aliases (same approach as root bundle.mjs)
const packagesDir = path.join(rootDir, "packages");
const { workspaces } = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
const workspaceDirs = await readdir(packagesDir, { withFileTypes: true });
const workspaceAliases = {};
const workspacePackageNames = new Set();
const workspaceNpmDeps = new Set();

for (const dir of workspaceDirs.filter((d) => d.isDirectory())) {
  if (!workspaces.includes("packages/*") && !workspaces.includes(`packages/${dir.name}`)) continue;
  const pkgPath = path.join(packagesDir, dir.name, "package.json");
  let pkgContents;
  try {
    pkgContents = await readFile(pkgPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") continue;
    throw error;
  }
  const pkg = JSON.parse(pkgContents);
  workspacePackageNames.add(pkg.name);
  workspaceAliases[pkg.name] = path.join(packagesDir, dir.name, "src");

  // Resolve sub-path exports (e.g. "toolcraft/mcp" → "packages/toolcraft/src/mcp.ts")
  if (pkg.exports && typeof pkg.exports === "object") {
    for (const [subpath, value] of Object.entries(pkg.exports)) {
      if (subpath === ".") continue;
      const clean = subpath.replace(/^\.\//, "");
      // Derive source path from the export's import field (dist/x.js → src/x.ts)
      const importPath = typeof value === "string" ? value : value?.import;
      if (typeof importPath === "string") {
        const srcPath = importPath.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ".ts");
        workspaceAliases[`${pkg.name}/${clean}`] = path.join(packagesDir, dir.name, srcPath);
      }
    }
  }

  // Collect npm dependencies from workspace packages for externalization
  for (const dep of Object.keys(pkg.dependencies || {})) {
    workspaceNpmDeps.add(dep);
  }
  for (const dep of Object.keys(pkg.peerDependencies || {})) {
    workspaceNpmDeps.add(dep);
  }
}

const packageJson = JSON.parse(
  await readFile(path.join(packageDir, "package.json"), "utf8")
);

// External = own deps + transitive workspace npm deps, minus workspace packages themselves
const ownDeps = Object.keys(packageJson.dependencies ?? {});
const allExternalDeps = new Set([...ownDeps, ...workspaceNpmDeps]);
for (const pkg of workspacePackageNames) {
  allExternalDeps.delete(pkg);
}
const graph = resolveConsumerGraph({ alias: workspaceAliases, external: [...allExternalDeps, "node:*"] }, canonicalFs);

async function getEntryPoints(directory, relative = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const entryRelativePath = path.join(relative, entry.name);
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...await getEntryPoints(entryPath, entryRelativePath));
      continue;
    }

    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) {
      continue;
    }

    files.push(path.join(srcDir, entryRelativePath));
  }

  return files;
}

const entryPoints = await getEntryPoints(srcDir);

await esbuild.build({
  entryPoints,
  outdir: distDir,
  outbase: srcDir,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node18",
  sourcemap: true,
  ...graph,
  loader: { ".md": "text" },
});

await copyTerminalPngAssets(
  fs,
  path.resolve(path.dirname(createRequire(new URL("../../terminal-pilot/package.json", import.meta.url)).resolve("terminal-png")), "../assets"),
  path.join(packageDir, "assets")
);

const cliPath = path.join(distDir, "cli.js");
const cliContents = await readFile(cliPath, "utf8");

if (!cliContents.startsWith("#!/usr/bin/env node")) {
  await writeFile(cliPath, `#!/usr/bin/env node\n${cliContents}`, "utf8");
}
