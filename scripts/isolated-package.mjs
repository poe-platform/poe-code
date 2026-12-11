import assert from "node:assert/strict";
import fs from "node:fs";
import { builtinModules, createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

function pinDependencies(manifest, packages) {
  const pinned = structuredClone(manifest);
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    for (const [name, version] of Object.entries(pinned[field] ?? {})) {
      const dependency = packages.get(name);
      if (!dependency || version.startsWith("npm:")) continue;
      const published = dependency.manifest.name.startsWith("@poe-platform/")
        ? dependency.manifest.name : "@poe-platform/" + dependency.directory;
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
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    if (installation[field]) installation[field] = Object.fromEntries(
      Object.entries(installation[field]).filter(([name, version]) => !packages.has(name) && !version.startsWith("file:")));
  }
  const tasks = {};
  for (const task of ["build", "lint", "test:unit"]) {
    tasks[task] = {
      ...configuration.tasks[task],
      ...configuration.tasks[manifest.name + "#" + task],
      dependsOn: task === "build" ? [] : ["build"]
    };
  }
  // ESLint authenticates repository-wide boundary receipts. Keep that check fresh
  // until its complete external inputs can be represented in a package cache key.
  tasks.lint.cache = false;
  tasks["test:unit"].inputs = [...(tasks["test:unit"].inputs ?? ["$TURBO_DEFAULT$"]),
    "$TURBO_ROOT$/vitest.config.ts", "$TURBO_ROOT$/tests/setup.ts", "$TURBO_ROOT$/tests/test-env.ts"];
  return { root: installation, manifest, turbo: { ...configuration, tasks } };
}

export function isolatedLockfile(lock, root, directory, manifest) {
  const isolated = structuredClone(lock);
  const selected = "packages/" + directory;
  for (const [location, entry] of Object.entries(isolated.packages)) {
    if (entry.link && entry.resolved !== selected || location.startsWith("packages/")
      && location !== selected && !location.startsWith(selected + "/node_modules/")) {
      delete isolated.packages[location];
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
    if (specifier.startsWith(".") || specifier.startsWith("#") || specifier.startsWith("node:") || builtinModules.includes(specifier)) continue;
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

export function normalizeSharedRuntimes(directory, packages) {
  if (directory !== "safe-bash") return;
  const semver = createRequire(import.meta.url)("semver");
  const read = filename => JSON.parse(fs.readFileSync(filename, "utf8"));
  assert.deepEqual(read("package.json").workspaces, ["packages/safe-bash"], "Expected an isolated Safe Bash installation");
  for (const root of ["node_modules", "packages/safe-bash/node_modules"]) {
    if (fs.existsSync(root)) assert.ok(!fs.lstatSync(root).isSymbolicLink(), "Shared runtime normalization requires local node_modules");
  }
  const installedManifests = [];
  const pending = ["node_modules", "packages/safe-bash/node_modules"].filter(root => fs.existsSync(root));
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.resolve(directory, entry.name);
      if (entry.isDirectory()) pending.push(filename);
      else if (entry.isFile() && entry.name === "package.json") installedManifests.push(filename);
    }
  }
  const selected = [...packages.values()].find(pkg => pkg.directory === directory).manifest;
  const pins = { ...selected.devDependencies, ...selected.dependencies };
  const removals = [];
  const aliases = [];
  const promotions = [];
  for (const { directory: owner, manifest } of packages.values()) {
    const published = manifest.name.startsWith("@poe-platform/") ? manifest.name : "@poe-platform/" + owner;
    const filesystem = owner === "safe-fs" && selected.dependencies?.[published] !== undefined;
    const names = Object.entries(pins).filter(([, pin]) => typeof pin === "string" && pin.startsWith(`npm:${published}@`))
      .map(([name]) => name);
    if (filesystem) names.push(published, manifest.name);
    let version;
    for (const name of new Set(names)) {
      const hoisted = path.resolve("node_modules", name);
      const local = path.resolve("packages/safe-bash/node_modules", name);
      const canonical = fs.existsSync(local) ? local : hoisted;
      const publicDirectory = path.resolve("node_modules", published);
      if (fs.lstatSync(hoisted, { throwIfNoEntry: false })?.isSymbolicLink()) {
        assert.ok(filesystem && name !== published
          && path.resolve(path.dirname(hoisted), fs.readlinkSync(hoisted)) === publicDirectory,
        "Unapproved hoisted runtime link: " + name);
      }
      assert.ok(!fs.lstatSync(canonical).isSymbolicLink()
        || filesystem && name !== published && fs.realpathSync(canonical) === fs.realpathSync(publicDirectory),
      "Shared runtime must be an installed published package: " + name);
      const installed = read(path.join(canonical, "package.json"));
      assert.equal(installed.name, published, "Unexpected canonical shared runtime: " + name);
      const pin = selected.dependencies?.[name] ?? selected.devDependencies?.[name];
      assert.ok(pin === `npm:${published}@${installed.version}` || name === published && pin === installed.version,
        "Shared runtime does not match its selected published pin: " + name);
      if (filesystem && version !== undefined) assert.equal(installed.version, version, "Shared runtime aliases must select the same published version");
      version = installed.version;
      if (filesystem && name !== published) {
        aliases.push({ canonical: hoisted, publicDirectory });
        if (canonical !== hoisted) removals.push(canonical);
      }
      if ((!filesystem || name === published) && canonical !== hoisted) promotions.push({ source: canonical, target: hoisted });
      for (const filename of installedManifests) {
        const parent = path.dirname(filename);
        if (parent === canonical || !parent.endsWith(path.sep + path.join("node_modules", name))) continue;
        const nested = read(filename);
        assert.equal(nested.name, installed.name, "Unexpected nested shared runtime: " + parent);
        assert.ok(semver.lte(nested.version, installed.version), "Nested shared runtime is newer than the selected published pin: " + parent);
        removals.push(parent);
      }
    }
  }
  // Main's bundle uses its explicitly pinned published dependency versions.
  for (const directory of removals) fs.rmSync(directory, { recursive: true, force: true });
  for (const { source, target } of promotions) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(source, target);
  }
  for (const { canonical, publicDirectory } of aliases) {
    if (fs.existsSync(canonical) && fs.lstatSync(canonical).isSymbolicLink()) continue;
    fs.rmSync(canonical, { recursive: true, force: true });
    fs.symlinkSync(path.relative(path.dirname(canonical), publicDirectory), canonical, "dir");
  }
}

export function materializeBundledDependencies(directory) {
  if (directory !== "safe-bash") return;
  const root = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.deepEqual(root.workspaces, ["packages/safe-bash"], "Expected an isolated Safe Bash installation");
  const target = "packages/safe-bash/node_modules";
  assert.ok(!fs.lstatSync("node_modules").isSymbolicLink(), "Bundling requires local node_modules");
  fs.mkdirSync(target, { recursive: true });
  assert.ok(!fs.lstatSync(target).isSymbolicLink(), "Bundling requires local node_modules");
  for (const entry of fs.readdirSync("node_modules", { withFileTypes: true })) {
    if (entry.name.startsWith(".") || !entry.isDirectory()) continue;
    const names = entry.name.startsWith("@")
      ? fs.readdirSync(path.join("node_modules", entry.name)).map(name => path.join(entry.name, name)) : [entry.name];
    for (const name of names) {
      const source = path.join("node_modules", name), destination = path.join(target, name);
      if (fs.existsSync(destination) || !fs.lstatSync(source).isDirectory()) continue;
      fs.cpSync(source, destination, { recursive: true });
    }
  }
}

export async function canonicalizeBundledFilesystem(directory, packages) {
  if (directory !== "safe-bash") return;
  const read = filename => JSON.parse(fs.readFileSync(filename, "utf8"));
  const write = (filename, value) => fs.writeFileSync(filename, JSON.stringify(value, null, 2) + "\n");
  assert.deepEqual(read("package.json").workspaces, ["packages/safe-bash"], "Expected an isolated Safe Bash installation");
  const filesystem = [...packages.values()].find(pkg => pkg.directory === "safe-fs");
  assert.ok(filesystem, "Missing canonical filesystem package");
  const alias = filesystem.manifest.name;
  const published = alias.startsWith("@poe-platform/") ? alias : "@poe-platform/" + filesystem.directory;
  const root = "packages/safe-bash";
  const manifest = read(root + "/package.json");
  const installed = read(path.join("node_modules", published, "package.json"));
  assert.equal(manifest.dependencies[published], installed.version, "Public filesystem must retain its selected published pin");
  const { rewriteModuleSpecifiers } = await import("./module-specifiers.mjs");
  for (const name of new Set([alias, published])) fs.rmSync(path.join(root, "node_modules", name), { recursive: true, force: true });
  const pending = [root + "/dist", root + "/node_modules"];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) { pending.push(filename); continue; }
      if (!entry.isFile()) continue;
      if (entry.name === "package.json") {
        const child = read(filename);
        let changed = false;
        for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta"]) {
          for (const name of new Set([alias, published])) {
            if (!Object.hasOwn(child[field] ?? {}, name)) continue;
            delete child[field][name];
            changed = true;
          }
        }
        for (const field of ["bundleDependencies", "bundledDependencies"]) {
          if (!Array.isArray(child[field])) continue;
          const names = child[field].filter(name => name !== alias && name !== published);
          if (names.length !== child[field].length) { child[field] = names; changed = true; }
        }
        if (changed) write(filename, child);
      } else if ([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"].some(extension => entry.name.endsWith(extension))) {
        const text = fs.readFileSync(filename, "utf8");
        if (!text.includes(alias)) continue;
        const rewritten = rewriteModuleSpecifiers(filename, text, (specifier, kind) => kind === "module"
          && (specifier === alias || specifier.startsWith(alias + "/")) ? published + specifier.slice(alias.length) : specifier);
        if (rewritten !== text) fs.writeFileSync(filename, rewritten);
      }
    }
  }
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta"]) {
    if (alias !== published) delete manifest[field]?.[alias];
  }
  manifest.bundleDependencies = Object.keys(manifest.dependencies).filter(name => name !== published);
  delete manifest.bundledDependencies;
  write(root + "/package.json", manifest);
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
    normalizeSharedRuntimes(directory, packages);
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
    materializeBundledDependencies(directory);
    await canonicalizeBundledFilesystem(directory, packages);
  }
}
