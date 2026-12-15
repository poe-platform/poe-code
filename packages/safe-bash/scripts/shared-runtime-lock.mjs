import assert from "node:assert/strict";
import path from "node:path";

export function* sharedRuntimePackages(selected, packages) {
  const pins = { ...selected.devDependencies, ...selected.dependencies };
  for (const { directory: owner, manifest } of packages.values()) {
    const published = manifest.name.startsWith("@poe-platform/") ? manifest.name : "@poe-platform/" + owner;
    const filesystem = owner === "safe-fs" && selected.dependencies?.[published] !== undefined;
    const names = Object.entries(pins).filter(([, pin]) => typeof pin === "string" && (pin.startsWith(`npm:${published}@`) || pin.startsWith(`https://registry.npmjs.org/${published}/-/`)))
      .map(([name]) => name);
    if (filesystem) names.push(published, manifest.name);
    yield { published, filesystem, names: new Set(names) };
  }
}

export function pruneSharedRuntimeLock(lock, packages, compareVersions) {
  assert.deepEqual(lock.packages[""].workspaces, ["packages/safe-bash"], "Expected an isolated Safe Bash installation");
  const selected = [...packages.values()].find(pkg => pkg.directory === "safe-bash").manifest;
  const canonicalDirectories = new Set(), protectedTrees = new Set(), runtimes = new Map();
  const registryRecord = record => record && !record.link && typeof record.version === "string"
    && typeof record.integrity === "string" && record.integrity.length > 0 && typeof record.resolved === "string"
    && (record.resolved.startsWith("https://npm.pkg.github.com/download/") || record.resolved.startsWith("https://registry.npmjs.org/"));
  const assertIdentity = (record, published, name) => {
    assert.equal(record.name ?? name, published, "Unexpected shared runtime lock identity: " + name);
    assert.ok(record.resolved.startsWith(`https://npm.pkg.github.com/download/${published}/${record.version}/`)
      || record.resolved === `https://registry.npmjs.org/${published}/-/${published.split("/").at(-1)}-${record.version}.tgz`,
    "Unexpected shared runtime registry identity: " + name);
  };
  for (const { published, filesystem, names } of sharedRuntimePackages(selected, packages)) {
    let version;
    for (const name of names) {
      const hoisted = "node_modules/" + name, local = "packages/safe-bash/" + hoisted;
      const canonical = Object.hasOwn(lock.packages, local) ? local : hoisted;
      // Promotion copies the original lock subtree; preserve its complete source.
      canonicalDirectories.add(canonical);
      if (canonical === local) protectedTrees.add(local);
      if (filesystem) {
        protectedTrees.add(hoisted);
        protectedTrees.add(local);
        protectedTrees.add("node_modules/" + published);
      }
      const installed = lock.packages[canonical];
      runtimes.set(name, { published });
      const pin = selected.dependencies?.[name] ?? selected.devDependencies?.[name];
      // Release tarballs are checked after installation. Preserve their trees
      // even when npm retains a registry record from the resolution cache.
      if (filesystem && pin?.startsWith("file:")) continue;
      if (!registryRecord(installed)) continue;
      assertIdentity(installed, published, name);
      assert.ok(pin === `npm:${published}@${installed.version}` || name === published && pin === installed.version
        || pin === `https://registry.npmjs.org/${published}/-/${published.split("/").at(-1)}-${installed.version}.tgz`,
      "Shared runtime lock does not match its selected published pin: " + name);
      if (filesystem && version !== undefined) assert.equal(installed.version, version, "Shared runtime aliases must select the same published version");
      version = installed.version;
      runtimes.set(name, { published, version });
    }
  }
  const candidates = new Map();
  for (const location of Object.keys(lock.packages)) {
    if (!location.startsWith("node_modules/") && !location.startsWith("packages/safe-bash/node_modules/")) continue;
    if ([...canonicalDirectories].some(directory => location === directory || directory.startsWith(location + "/"))
      || [...protectedTrees].some(directory => location === directory || location.startsWith(directory + "/"))) continue;
    for (const [name, runtime] of runtimes) {
      if (location === "node_modules/" + name || location.endsWith("/node_modules/" + name)) {
        candidates.set(location, { name, ...runtime });
      }
    }
  }
  const removals = [];
  for (const [location, runtime] of candidates) {
    let parent = path.posix.dirname(location);
    while (parent !== "." && !candidates.has(parent)) parent = path.posix.dirname(parent);
    if (parent !== ".") continue;
    const record = lock.packages[location];
    // Bundled and incomplete records still require installed-manifest validation.
    if (runtime.version === undefined || record.inBundle || !registryRecord(record)) continue;
    assertIdentity(record, runtime.published, runtime.name);
    assert.ok(compareVersions(record.version, runtime.version) <= 0,
      "Nested shared runtime is newer than the selected published pin: " + location);
    removals.push(location);
  }
  // Validate every retained-parent boundary before mutating the resolved lock.
  for (const location of Object.keys(lock.packages)) {
    if (removals.some(directory => location === directory || location.startsWith(directory + "/"))) delete lock.packages[location];
  }
}

