import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { transform } from "esbuild";
import { canonicalFs, collectPackageFiles, publicFsSpecifier } from "../packages/package-lint/dist/bundle-policy.js";
import { bundledRuntimeNodes, finalizePublicPackage, publicBundledManifest } from "./finalize-public-package.mjs";
import { externalizeBundledFilesystem } from "./manage-bundled-workspace-deps.mjs";

function stagedTargets(target) {
  if (typeof target === "string") return "./dist/" + (target.startsWith("./") ? target.slice(2) : target);
  if (target === null) return null;
  return Object.fromEntries(Object.entries(target).map(([key, value]) => [key, stagedTargets(value)]));
}

export async function stageRootPackage(root, destination, dependencies) {
  assert.ok(!fs.existsSync(destination), "Root publication directory already exists");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  // Preserve dist-to-workspace paths and give both one ancestor dependency tree.
  // The inner manifest also preserves self imports, private imports and CLI version reads.
  const runtime = publicBundledManifest(manifest);
  delete runtime.workspaces;
  // Ordinary version dependencies select peer packages in Bun. SafeFS stays
  // a peer so npm cannot install a separate filesystem beneath this package.
  for (const [name, version] of Object.entries(runtime.peerDependencies ?? {})) {
    if (runtime.dependencies?.[name]) runtime.dependencies[name] = version;
  }
  const filesystemPeer = runtime.peerDependencies?.[canonicalFs.specifier];
  if (filesystemPeer) for (const name of Object.keys(runtime.dependencies ?? {})) {
    if (publicFsSpecifier(name)) delete runtime.dependencies[name];
  }
  // npm 12 blocks transitive tarball URL requests by default. Keep source pins,
  // but publish the exact installed registry version for consumer resolution.
  for (const [name, specifier] of Object.entries(runtime.dependencies ?? {})) {
    if (!specifier.startsWith("https://registry.npmjs.org/")) continue;
    const installed = JSON.parse(fs.readFileSync(path.join(root, "node_modules", name, "package.json"), "utf8"));
    assert.equal(installed.name, name, "Unexpected public dependency name");
    assert.equal(typeof installed.version, "string", "Missing public dependency version");
    runtime.dependencies[name] = installed.version;
  }
  const external = new Set([
    ...Object.keys(runtime.dependencies ?? {}), ...Object.keys(runtime.peerDependencies ?? {})
  ].map(name => "node_modules/" + name));
  if (filesystemPeer) for (const node of dependencies) {
    if (publicFsSpecifier(node.location.split("node_modules/").at(-1))) external.add(node.location);
  }
  dependencies = dependencies.filter(node => !external.has(node.location)).map(node => {
    const bundled = structuredClone(node);
    for (const field of ["dependencies", "optionalDependencies"]) {
      for (const name of Object.keys(bundled[field] ?? {})) {
        const resolved = node.to.find(location => location.endsWith("node_modules/" + name));
        if (external.has(resolved)) delete bundled[field][name];
      }
    }
    return bundled;
  });
  dependencies = bundledRuntimeNodes(manifest, dependencies);
  const metadata = path.join(root, "dist/metafile.json");
  const inlined = fs.existsSync(metadata) ? JSON.parse(fs.readFileSync(metadata, "utf8")).inlinedDependencies ?? [] : [];
  const bundled = manifest.bundleDependencies ?? manifest.bundledDependencies ?? [];
  assert.ok(Array.isArray(inlined) && inlined.every(name => bundled.includes(name)), "Unexpected inlined dependency");
  const retainedRuntime = new Set(bundledRuntimeNodes({ ...manifest,
    bundleDependencies: bundled.filter(name => !inlined.includes(name))
  }, dependencies).map(node => node.location));
  const published = structuredClone(runtime);
  for (const field of ["main", "types", "bin", "exports", "imports"]) {
    if (published[field]) published[field] = stagedTargets(published[field]);
  }
  published.files = ["dist", "README.md", "LICENSE"];
  for (const node of dependencies) {
    assert.ok(node.location.startsWith("node_modules/") && !node.location.split("/").includes("..") &&
      !fs.lstatSync(node.path).isSymbolicLink(), "Expected an installed package, not a workspace link: " + node.location);
  }
  const files = await collectPackageFiles(root, manifest.files, {
    readdir: filename => fs.promises.readdir(filename, { withFileTypes: true }),
    stat: filename => fs.promises.stat(filename)
  });
  for (const filename of files) {
    const target = path.join(destination, "dist", filename);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, filename), target);
  }
  for (const filename of ["README.md", "LICENSE"]) fs.copyFileSync(path.join(root, filename), path.join(destination, filename));
  fs.writeFileSync(path.join(destination, "dist/package.json"), JSON.stringify(runtime, null, 2) + "\n");
  const stagedDependencies = dependencies.map(node => {
    const target = path.join(destination, node.location);
    fs.mkdirSync(target, { recursive: true });
    for (const entry of fs.readdirSync(node.path)) {
      if (entry !== "node_modules") fs.cpSync(path.join(node.path, entry), path.join(target, entry), { recursive: true });
    }
    return { ...node, path: target };
  });
  // Finalization selects the actual runtime closure and strips bundle metadata
  // which would otherwise make Bun request the embedded private packages again.
  fs.writeFileSync(path.join(destination, "package.json"), JSON.stringify({ ...published,
    bundleDependencies: manifest.bundleDependencies ?? manifest.bundledDependencies
  }, null, 2) + "\n");
  finalizePublicPackage(destination, stagedDependencies);
  if (filesystemPeer) externalizeBundledFilesystem(path.join(destination, "dist"), filesystemPeer);
  const embedded = path.join(destination, "dist/node_modules");
  const owners = dependencies.toSorted((left, right) => right.location.length - left.location.length);
  if (fs.existsSync(embedded)) for (const filename of fs.readdirSync(embedded, { recursive: true })) {
    if (![".js", ".mjs", ".cjs"].some(extension => filename.endsWith(extension))) continue;
    const target = path.join(embedded, filename);
    if (!fs.lstatSync(target).isFile()) continue;
    const owner = owners.find(node => target.startsWith(path.join(destination, "dist", node.location) + path.sep));
    if (owner && !retainedRuntime.has(owner.location)) {
      fs.rmSync(target);
      continue;
    }
    const { code } = await transform(fs.readFileSync(target, "utf8"), {
      minifyWhitespace: true, minifySyntax: true, legalComments: "inline", sourcefile: filename
    });
    fs.writeFileSync(target, code);
  }
  fs.rmSync(path.join(destination, "node_modules"), { recursive: true, force: true });
}
