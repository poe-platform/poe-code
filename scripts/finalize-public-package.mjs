import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function publicBundledManifest(manifest) {
  const result = structuredClone(manifest);
  const bundled = result.bundleDependencies ?? result.bundledDependencies ?? [];
  assert.ok(Array.isArray(bundled), "Expected explicit bundled dependencies");
  for (const name of bundled) {
    delete result.dependencies?.[name];
    delete result.optionalDependencies?.[name];
  }
  // npm's publish-time normalization recreates '*' dependency requests from this list.
  delete result.bundleDependencies;
  delete result.bundledDependencies;
  return result;
}

export function removeDevelopmentArtifacts(directory) {
  // These published dependencies include a test bundle and a static linker
  // library. Neither is used by their runtime or public exports.
  for (const filename of [
    "dist/node_modules/safe-bash-command-ssconvert/dist/testing",
    "dist/node_modules/safe-bash-command-ruby/dist/runtime/usr/local/lib/libruby-static.a",
  ]) fs.rmSync(path.join(directory, filename), { recursive: true, force: true });
  const pending = [path.join(directory, "dist")];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const filename = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(filename);
      else if (entry.isFile() && [".js.map", ".mjs.map", ".cjs.map", ".d.ts.map", ".d.mts.map", ".d.cts.map"]
        .some(suffix => entry.name.endsWith(suffix))) fs.rmSync(filename);
    }
  }
}

export function finalizePublicPackage(directory, dependencies) {
  const root = path.resolve(directory);
  const filename = path.join(root, "package.json");
  const manifest = JSON.parse(fs.readFileSync(filename, "utf8"));
  const nodes = new Map(dependencies.map(node => [node.location, node]));
  const pending = (manifest.bundleDependencies ?? manifest.bundledDependencies ?? []).map(name => "node_modules/" + name);
  const selected = new Set();
  while (pending.length) {
    const location = pending.pop();
    if (selected.has(location)) continue;
    const node = nodes.get(location);
    assert.ok(node, "Missing bundled runtime dependency: " + location);
    selected.add(location);
    for (const name of Object.keys({ ...node.dependencies, ...node.optionalDependencies })) {
      const dependency = node.to.find(location => location.endsWith("node_modules/" + name));
      assert.ok(dependency || Object.hasOwn(node.optionalDependencies ?? {}, name), "Missing bundled runtime dependency: " + name);
      if (dependency) pending.push(dependency);
    }
  }
  assert.ok(!fs.existsSync(path.join(root, "dist/node_modules")), "Bundled runtime destination already exists");
  for (const location of selected) {
    const node = nodes.get(location);
    const destination = path.join(root, "dist", location);
    fs.mkdirSync(destination, { recursive: true });
    // Nested dependencies are selected separately; their whole node_modules
    // directories can also contain peers which npm would not bundle.
    for (const entry of fs.readdirSync(node.path)) {
      if (entry !== "node_modules") {
        fs.renameSync(path.join(node.path, entry), path.join(destination, entry));
      }
    }
  }
  removeDevelopmentArtifacts(root);
  fs.writeFileSync(filename, JSON.stringify(publicBundledManifest(manifest), null, 2) + "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  finalizePublicPackage(process.argv[2], JSON.parse(fs.readFileSync(process.argv[3], "utf8")));
}
