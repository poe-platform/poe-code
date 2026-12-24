import assert from "node:assert/strict";
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

function pinDependencies(manifest, packages) {
  const pinned = structuredClone(manifest);
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    for (const [name, version] of Object.entries(pinned[field] ?? {})) {
      const dependency = packages.get(name);
      if (!dependency || version.startsWith("npm:") || version.startsWith("https://")) continue;
      if (!dependency.manifest.private && !dependency.manifest.name.startsWith("@")) {
        if (version === "*") pinned[field][name] = dependency.manifest.version;
        continue;
      }
      const published = dependency.manifest.name.startsWith("@poe-platform/")
        ? dependency.manifest.name : "@poe-platform/" + dependency.directory;
      if (field === "peerDependencies" && name === published) continue;
      const pin = version === "*" ? dependency.manifest.version
        : version.startsWith("^") || version.startsWith("~") ? version.slice(1) : version;
      assert.ok(pin.split(".").length === 3 && [...pin].every(character => "0123456789.".includes(character)), "Expected an exact package version: " + name);
      pinned[field][name] = `npm:${published}@${pin}`;
    }
  }
  return pinned;
}

export function isolatedPackage(root, packages, directory, configuration) {
  const selected = [...packages.values()].find(pkg => pkg.directory === directory);
  assert.ok(selected, "Unknown package directory: " + directory);
  const manifest = pinDependencies(selected.manifest, packages);
  if (directory === "safe-bash") {
    delete manifest.bundleDependencies;
    delete manifest.bundledDependencies;
  }
  const installation = structuredClone(root);
  installation.private = true;
  installation.workspaces = ["packages/" + directory];
  installation.scripts = {};
  delete installation.peerDependencies;
  delete installation.peerDependenciesMeta;
  const internalNames = new Set([...packages.values()].flatMap(pkg => [pkg.manifest.name,
    pkg.manifest.name.startsWith("@poe-platform/") ? pkg.manifest.name : "@poe-platform/" + pkg.directory]));
  // Preserve references used by transitive packages after removing root dependencies.
  for (const [name, version] of Object.entries(installation.overrides ?? {})) {
    if (name === manifest.name) {
      delete installation.overrides[name];
      continue;
    }
    if (typeof version !== "string" || !version.startsWith("$") || !internalNames.has(version.slice(1))) {
      if (internalNames.has(name)) delete installation.overrides[name];
      continue;
    }
    const referenced = version.slice(1);
    const pin = root.dependencies?.[referenced] ?? root.devDependencies?.[referenced] ?? root.optionalDependencies?.[referenced];
    assert.ok(pin, "Missing root override dependency: " + referenced);
    installation.overrides[name] = pin;
  }
  // npm only honors overrides from the installation root, not its workspace.
  if (manifest.overrides) installation.overrides = { ...installation.overrides, ...manifest.overrides };
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    if (installation[field]) installation[field] = Object.fromEntries(
      Object.entries(installation[field]).filter(([name, version]) => !internalNames.has(name) && !version.startsWith("file:")));
  }
  const tasks = {};
  for (const task of ["build", "lint", "test:unit"]) {
    tasks[task] = {
      ...configuration.tasks[task],
      ...configuration.tasks[manifest.name + "#" + task],
      dependsOn: task === "build" ? [] : ["build"]
    };
  }
  tasks["test:unit"].inputs = [...(tasks["test:unit"].inputs ?? ["$TURBO_DEFAULT$"]),
    "$TURBO_ROOT$/vitest.config.ts", "$TURBO_ROOT$/tests/setup.ts", "$TURBO_ROOT$/tests/test-env.ts"];
  if (manifest.poeCode?.scriptTests?.length) tasks["test:unit"].inputs.push(
    "$TURBO_ROOT$/vitest.package-scripts.config.ts",
    ...manifest.poeCode.scriptTests.flatMap(filename => ["$TURBO_ROOT$/" + filename,
      "$TURBO_ROOT$/" + filename.slice(0, -".test.ts".length) + ".ts"]));
  return { root: installation, manifest, turbo: { ...configuration, tasks } };
}

export function isolatedLockfile(lock, root, directory, manifest) {
  const isolated = structuredClone(lock);
  const selected = "packages/" + directory;
  const removed = new Set();
  // A monorepo lock can place identical runtime versions in separate subtrees.
  // Resolve published packages afresh so their class identities are shared in
  // the selected installation, while keeping external build tools locked.
  const published = Object.entries(lock.packages).filter(([location, entry]) =>
    !entry.link && (entry.name?.startsWith("@poe-platform/")
      || location.split("node_modules/").at(-1).startsWith("@poe-platform/")))
    .map(([location]) => location);
  for (const [location, entry] of Object.entries(isolated.packages)) {
    if (entry.link && entry.resolved !== selected || location.startsWith("packages/")
      && location !== selected && !location.startsWith(selected + "/node_modules/")
      || published.some(parent => location === parent || location.startsWith(parent + "/"))) {
      delete isolated.packages[location];
      removed.add(location);
    }
  }
  // npm trusts retained registry records even when their workspace-backed
  // transitives disappeared. Refresh only the dependency closures we broke.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [location, entry] of Object.entries(isolated.packages)) {
      if (entry.link || !location.includes("node_modules/")) continue;
      const dependencies = { ...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies };
      const broken = Object.keys(dependencies).some(name => {
        for (let parent = location; parent !== "."; parent = path.posix.dirname(parent)) {
          if (path.posix.basename(parent) === "node_modules") continue;
          const resolved = parent + "/node_modules/" + name;
          if (lock.packages[resolved]) return removed.has(resolved);
        }
        return removed.has("node_modules/" + name);
      });
      if (broken) {
        delete isolated.packages[location];
        removed.add(location);
        changed = true;
      }
    }
  }
  for (const [location, source] of [["", root], [selected, manifest]]) {
    const entry = isolated.packages[location] ??= {};
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      if (source[field]) entry[field] = structuredClone(source[field]);
      else delete entry[field];
    }
  }
  isolated.packages[""].workspaces = [...root.workspaces];
  return isolated;
}

export function publicationManifest(pkg, packages, imports) {
  const manifest = pinDependencies(pkg.manifest, packages);
  manifest.name = manifest.name.startsWith("@poe-platform/") ? manifest.name : "@poe-platform/" + pkg.directory;
  delete manifest.private;
  if (pkg.directory !== "safe-bash") {
    delete manifest.bundleDependencies;
    delete manifest.bundledDependencies;
  }
  manifest.publishConfig = { registry: "https://npm.pkg.github.com" };
  manifest.repository = {
    type: "git", url: "git+https://github.com/poe-platform/poe-code.git", directory: "packages/" + pkg.directory
  };
  manifest.dependencies ??= {};
  for (const specifier of imports) {
    if (specifier.startsWith(".") || specifier.startsWith("#") || specifier.startsWith("node:") || specifier.startsWith("cloudflare:") || builtinModules.includes(specifier)) continue;
    const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
    if (name === manifest.name || name === pkg.manifest.name || manifest.dependencies[name] || manifest.optionalDependencies?.[name] || manifest.peerDependencies?.[name]) continue;
    assert.ok(manifest.devDependencies?.[name], "Undeclared runtime dependency: " + name);
    manifest.dependencies[name] = manifest.devDependencies[name];
  }
  if (pkg.directory === "safe-bash") {
    // npm excludes dependencies also marked as development-only from bundles.
    for (const name of Object.keys(manifest.dependencies)) delete manifest.devDependencies?.[name];
  }
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, directory] = process.argv.slice(2);
  assert.ok(["prepare", "pack", "shared-runtime"].includes(command), "Expected prepare, pack, or shared-runtime and a package directory");
  const read = filename => JSON.parse(fs.readFileSync(filename, "utf8"));
  const write = (filename, value) => fs.writeFileSync(filename, JSON.stringify(value, null, 2) + "\n");
  const packages = new Map(fs.readdirSync("packages").filter(directory => fs.existsSync(`packages/${directory}/package.json`))
    .map(directory => { const manifest = read(`packages/${directory}/package.json`); return [manifest.name, { directory, manifest }]; }));
  const selected = [...packages.values()].find(pkg => pkg.directory === directory);
  assert.ok(selected, "Unknown package directory: " + directory);
  if (command === "prepare") {
    const prepared = isolatedPackage(read("package.json"), packages, directory, read("turbo.json"));
    write("package-lock.json", isolatedLockfile(read("package-lock.json"), prepared.root, directory, prepared.manifest));
    write("package.json", prepared.root);
    write(`packages/${directory}/package.json`, prepared.manifest);
    write("turbo.json", prepared.turbo);
    fs.writeFileSync(".npmrc", "@poe-platform:registry=https://npm.pkg.github.com\n");
  } else if (command === "shared-runtime") {
    const { normalizeSharedRuntimes } = await import("../packages/safe-bash/scripts/pack-dependencies.mjs");
    await normalizeSharedRuntimes(directory, packages);
  } else {
    const { rewriteModuleSpecifiers } = await import("./module-specifiers.mjs");
    const imports = [];
    const dist = `packages/${directory}/dist`;
    for (const entry of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || ![".js", ".mjs", ".cjs", ".ts"].some(extension => entry.name.endsWith(extension))) continue;
      const filename = path.join(entry.parentPath, entry.name);
      rewriteModuleSpecifiers(filename, fs.readFileSync(filename, "utf8"), (specifier, kind) => {
        if (kind === "module") imports.push(specifier);
        return specifier;
      });
    }
    write(`packages/${directory}/package.json`, publicationManifest(selected, packages, imports));
    if (directory === "safe-bash") {
      const { materializeBundledDependencies, canonicalizeBundledFilesystem } = await import("../packages/safe-bash/scripts/pack-dependencies.mjs");
      const bundled = materializeBundledDependencies(directory);
      await canonicalizeBundledFilesystem(directory, packages, bundled);
    }
  }
}
