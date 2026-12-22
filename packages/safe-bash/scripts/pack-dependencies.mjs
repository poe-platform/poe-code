import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

import { sharedRuntimePackages } from "./shared-runtime-lock.mjs";

export async function normalizeSharedRuntimes(directory, packages) {
  if (!["safe-bash-command-ffmpeg", "safe-bash-command-soffice", "safe-bash-command-gzip", "safe-bash-command-diff3", "safe-bash-command-diff", "safe-bash-command-cp", "safe-bash-command-csvcut", "safe-bash-compression-engine", "safe-bash-command-zstd", "safe-bash-command-zgrep", "safe-bash-command-zegrep", "safe-bash-command-zdiff", "safe-bash-command-zcmp", "safe-bash-command-xz", "safe-bash-command-xq", "safe-bash-command-xan", "safe-bash-command-which", "safe-bash-command-touch", "safe-bash-command-svgo", "safe-bash-io-engine", "safe-bash-command-tar", "safe-bash-command-find", "safe-bash-command-ls", "safe-bash-command-du", "safe-bash-command-tree", "safe-bash-command-truncate", "safe-bash-command-xmllint", "safe-bash", "safe-js", "safe-bash-command-python", "safe-bash-command-llm", "safe-bash-command-sed", "safe-bash-command-awk", "safe-bash-command-grep", "safe-bash-command-nl", "safe-bash-command-rg", "safe-bash-command-pdfinfo", "safe-bash-command-sort", "safe-bash-command-tac", "safe-bash-command-comm", "safe-bash-table-text-engine", "safe-bash-command-join", "safe-bash-command-paste", "safe-bash-command-column"].includes(directory)) return;
  const semver = createRequire(import.meta.url)("semver");
  const read = filename => JSON.parse(fs.readFileSync(filename, "utf8"));
  assert.deepEqual(read("package.json").workspaces, ["packages/" + directory], "Expected an isolated Safe Bash installation");
  for (const root of ["node_modules", "packages/" + directory + "/node_modules"]) {
    if (fs.existsSync(root)) assert.ok(!fs.lstatSync(root).isSymbolicLink(), "Shared runtime normalization requires local node_modules");
  }
  const installedManifests = [];
  const pending = ["node_modules", "packages/" + directory + "/node_modules"].filter(root => fs.existsSync(root));
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const filename = path.resolve(directory, entry.name);
      if (entry.name.startsWith("@")) {
        pending.push(filename);
        continue;
      }
      const manifest = path.join(filename, "package.json");
      if (fs.lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) installedManifests.push(manifest);
      // npm dependencies and this repository's standalone bundled dependencies.
      for (const parent of [filename, path.join(filename, "dist")]) {
        if (!fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) continue;
        const dependencies = path.join(parent, "node_modules");
        if (fs.lstatSync(dependencies, { throwIfNoEntry: false })?.isDirectory()) pending.push(dependencies);
      }
    }
  }
  const selected = [...packages.values()].find(pkg => pkg.directory === directory).manifest;
  const removals = [];
  const nestedRuntimes = new Map();
  const aliases = [];
  const promotions = [];
  for (const { published, filesystem, names } of sharedRuntimePackages(selected, packages)) {
    let version;
    for (const name of names) {
      const hoisted = path.resolve("node_modules", name);
      const local = path.resolve("packages", directory, "node_modules", name);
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
      assert.ok(pin === `npm:${published}@${installed.version}` || name === published && pin === installed.version
        || pin === `https://registry.npmjs.org/${published}/-/${published.split("/").at(-1)}-${installed.version}.tgz`,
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
        nestedRuntimes.set(parent, installed);
        removals.push(parent);
      }
    }
  }
  const removalRoots = new Set(removals);
  for (const directory of removalRoots) {
    for (let parent = path.dirname(directory); parent !== path.dirname(parent); parent = path.dirname(parent)) {
      if (removalRoots.has(parent)) {
        removalRoots.delete(directory);
        break;
      }
    }
  }
  // Descendants of a discarded package cannot constrain the retained runtime.
  for (const directory of removalRoots) {
    const installed = nestedRuntimes.get(directory);
    if (installed === undefined) continue;
    const nested = read(path.join(directory, "package.json"));
    assert.equal(nested.name, installed.name, "Unexpected nested shared runtime: " + directory);
    assert.ok(semver.lte(nested.version, installed.version), "Nested shared runtime is newer than the selected published pin: " + directory);
  }
  const lock = fs.existsSync("package-lock.json") ? read("package-lock.json") : undefined;
  if (lock) {
    const installed = { ...lock.packages };
    const removedDirectories = [...removalRoots, ...promotions.map(({ source }) => source), ...aliases.map(({ canonical }) => canonical)];
    for (const location of Object.keys(installed)) {
      const absolute = path.resolve(location);
      if (removedDirectories.some(directory => absolute === directory || absolute.startsWith(directory + path.sep))) delete lock.packages[location];
    }
    for (const { source, target } of promotions) {
      for (const [location, record] of Object.entries(installed)) {
        const absolute = path.resolve(location);
        if (absolute !== source && !absolute.startsWith(source + path.sep)) continue;
        const destination = path.join(target, path.relative(source, absolute));
        lock.packages[path.relative(process.cwd(), destination).split(path.sep).join("/")] = record;
      }
    }
    for (const { canonical, publicDirectory } of aliases) {
      lock.packages[path.relative(process.cwd(), canonical).split(path.sep).join("/")] = {
        resolved: path.relative(process.cwd(), publicDirectory).split(path.sep).join("/"), link: true
      };
    }
  }
  // Main's bundle uses its explicitly pinned published dependency versions.
  const directories = [...removalRoots];
  for (let offset = 0; offset < directories.length; offset += 4) {
    // A failed batch may partially remove roots; finish it before rejecting.
    const results = await Promise.allSettled(directories.slice(offset, offset + 4)
      .map(directory => fs.promises.rm(directory, { recursive: true, force: true })));
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  for (const { source, target } of promotions) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(source, target);
  }
  for (const { canonical, publicDirectory } of aliases) {
    if (fs.existsSync(canonical) && fs.lstatSync(canonical).isSymbolicLink()) continue;
    fs.rmSync(canonical, { recursive: true, force: true });
    fs.symlinkSync(path.relative(path.dirname(canonical), publicDirectory), canonical, "dir");
  }
  if (lock) fs.writeFileSync("package-lock.json", JSON.stringify(lock, null, 2) + "\n");
}

export function materializeBundledDependencies(directory) {
  if (!["safe-bash", "safe-fs", "safe-js"].includes(directory)) return;
  const root = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.deepEqual(root.workspaces, ["packages/" + directory], "Expected an isolated Safe Bash installation");
  const target = "packages/" + directory + "/node_modules";
  assert.ok(!fs.lstatSync("node_modules").isSymbolicLink(), "Bundling requires local node_modules");
  fs.mkdirSync(target, { recursive: true });
  assert.ok(!fs.lstatSync(target).isSymbolicLink(), "Bundling requires local node_modules");
  const graph = JSON.parse(execFileSync("npm", ["query", "*", "--workspaces=false"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));
  const nodes = new Map(graph.map(node => [node.location, node]));
  const pending = ["packages/" + directory], selected = new Set();
  const external = new Set(directory === "safe-fs" ? [] : ["@poe-platform/safe-fs", "@poe-code/safe-fs", "@poe-platform/xml-ast", "@poe-code/xml-ast"]);
  while (pending.length) {
    const requested = pending.pop();
    const local = "packages/" + directory + "/" + requested;
    // Preserve installed workspace-local packages, as materialization already
    // does, and follow that exact node's dependencies rather than another version.
    const location = requested.startsWith("node_modules/") && nodes.has(local) ? local : requested;
    if (selected.has(location)) continue;
    const node = nodes.get(location);
    assert.ok(node, "Missing bundled runtime dependency: " + location);
    selected.add(location);
    // npm has already resolved versions, aliases, optional packages and peers.
    // As in npm's bundle selection, follow production and optional edges only.
    for (const name of Object.keys({ ...node.dependencies, ...node.optionalDependencies })) {
      if (external.has(name)) continue;
      const dependency = node.to.find(location => location.endsWith("node_modules/" + name));
      assert.ok(dependency || Object.hasOwn(node.optionalDependencies ?? {}, name), "Missing bundled runtime dependency: " + name);
      if (dependency) pending.push(dependency);
    }
  }
  const copies = [], bundledDirectories = new Set();
  for (const location of selected) {
    if (location === "packages/" + directory) continue;
    if (location.startsWith(target + "/")) {
      bundledDirectories.add(location);
      continue;
    }
    assert.ok(location.startsWith("node_modules/"), "Bundling requires installed published packages: " + location);
    const node = nodes.get(location), destination = path.join("packages", directory, location);
    bundledDirectories.add(destination);
    assert.ok(!fs.lstatSync(node.path).isSymbolicLink(), "Bundling requires installed published packages: " + location);
    if (fs.existsSync(destination)) {
      const installed = JSON.parse(fs.readFileSync(path.join(destination, "package.json"), "utf8"));
      assert.ok(installed.name === node.name && installed.version === node.version,
        "Bundled runtime version would be shadowed: " + location);
      continue;
    }
    copies.push({ source: node.path, destination });
  }
  const { developmentArtifactPaths, sourceMapSuffixes } = createRequire(import.meta.url)("../../../scripts/finalize-public-package.mjs");
  const omitted = new Set(developmentArtifactPaths.map(filename => path.resolve("packages", directory, filename)));
  for (const { source, destination } of copies) {
    fs.cpSync(source, destination, { recursive: true, filter: (filename, target) =>
      filename !== path.join(source, "node_modules") && !omitted.has(path.resolve(target))
      && (!sourceMapSuffixes.some(suffix => filename.endsWith(suffix)) || !fs.lstatSync(filename).isFile()) });
  }
  return bundledDirectories;
}

export async function canonicalizeBundledFilesystem(directory, packages, bundledDirectories) {
  if (!["safe-bash", "safe-js"].includes(directory)) return;
  const read = filename => JSON.parse(fs.readFileSync(filename, "utf8"));
  const write = (filename, value) => fs.writeFileSync(filename, JSON.stringify(value, null, 2) + "\n");
  assert.deepEqual(read("package.json").workspaces, ["packages/" + directory], "Expected an isolated Safe Bash installation");
  const filesystem = [...packages.values()].find(pkg => pkg.directory === "safe-fs");
  assert.ok(filesystem, "Missing canonical filesystem package");
  const alias = filesystem.manifest.name;
  const published = alias.startsWith("@poe-platform/") ? alias : "@poe-platform/" + filesystem.directory;
  const bundledOwners = new Set([alias, published, "@poe-code/xml-ast", "@poe-platform/xml-ast"]);
  const root = "packages/" + directory;
  const manifest = read(root + "/package.json");
  const installed = read(path.join("node_modules", published, "package.json"));
  if (manifest.dependencies[published] === `https://registry.npmjs.org/${published}/-/${published.split("/").at(-1)}-${installed.version}.tgz`) {
    manifest.dependencies[published] = installed.version;
  }
  assert.equal(manifest.dependencies[published], installed.version, "Public filesystem must retain its selected published pin");
  const { rewriteModuleSpecifiers } = await import("../../../scripts/module-specifiers.mjs");
  for (const name of bundledOwners) fs.rmSync(path.join(root, "node_modules", name), { recursive: true, force: true });
  const pending = [root + "/dist", ...bundledDirectories];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" || !bundledDirectories.has(directory)) pending.push(filename);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name === "package.json") {
        const child = read(filename);
        let changed = false;
        for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta"]) {
          for (const name of bundledOwners) {
            if (!Object.hasOwn(child[field] ?? {}, name)) continue;
            delete child[field][name];
            changed = true;
          }
          // The bundle already contains main's normalized published versions.
          for (const name of Object.keys(child[field] ?? {})) {
            const pin = manifest.dependencies[name] ?? manifest.devDependencies?.[name];
            if (field === "peerDependenciesMeta" || typeof pin !== "string"
              || !(pin.startsWith("npm:") || pin.startsWith("https://registry.npmjs.org/@poe-platform/")) || child[field][name] === pin) continue;
            child[field][name] = pin;
            changed = true;
          }
        }
        for (const field of ["bundleDependencies", "bundledDependencies"]) {
          if (!Array.isArray(child[field])) continue;
          const names = child[field].filter(name => !bundledOwners.has(name));
          if (names.length !== child[field].length) { child[field] = names; changed = true; }
        }
        if (changed) write(filename, child);
      } else if ([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"].some(extension => entry.name.endsWith(extension))) {
        const text = fs.readFileSync(filename, "utf8");
        if (![...bundledOwners].some(name => name !== published && text.includes(name))) continue;
        const rewritten = rewriteModuleSpecifiers(filename, text, (specifier, kind) => {
          if (kind !== "module") return specifier;
          if (["@poe-code/xml-ast", "@poe-platform/xml-ast"].includes(specifier)) return published + "/xml";
          return specifier === alias || specifier.startsWith(alias + "/") ? published + specifier.slice(alias.length) : specifier;
        });
        if (rewritten !== text) fs.writeFileSync(filename, rewritten);
      }
    }
  }
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta"]) {
    for (const name of bundledOwners) if (name !== published) delete manifest[field]?.[name];
  }
  manifest.bundleDependencies = Object.keys(manifest.dependencies).filter(name => name !== published);
  delete manifest.bundledDependencies;
  write(root + "/package.json", manifest);
}
