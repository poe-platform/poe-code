import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import semver from "semver";

export async function updatePublishedPackages(root, metadata, refreshLock, dependencyName = "") {
  const manifests = new Map();
  const names = new Map();
  for (const directory of fs.readdirSync(path.join(root, "packages"))) {
    const file = path.join(root, "packages", directory, "package.json");
    if (!fs.existsSync(file)) continue;
    const original = fs.readFileSync(file, "utf8");
    const manifest = JSON.parse(original);
    const name = manifest.name.startsWith("@poe-platform/") || !manifest.private
      ? manifest.name : "@poe-platform/" + directory;
    const entry = { directory, file, original, manifest, name };
    manifests.set(directory, entry);
    names.set(directory, entry);
    names.set(manifest.name, entry);
    names.set(name, entry);
  }
  const fields = ["dependencies", "devDependencies", "optionalDependencies"];
  const selected = [manifests.get("safe-bash")];
  assert.ok(selected[0], "Missing packages/safe-bash/package.json");
  if (!dependencyName) selected.push(...[...manifests.values()].filter(entry => entry.directory.startsWith("safe-bash-command-")));
  if (dependencyName) assert.ok(names.has(dependencyName), "Unknown dependency: " + dependencyName);
  const requests = new Map();
  const edits = [];
  for (const entry of selected) for (const field of fields) {
    for (const [name, pin] of Object.entries(entry.manifest[field] ?? {})) {
      const dependency = names.get(name);
      if (dependencyName && dependency !== names.get(dependencyName)) continue;
      if (!dependency || !dependency.manifest.private && !dependency.name.startsWith("@poe-platform/safe-")
        || ["file:", "link:", "workspace:"].some(prefix => pin.startsWith(prefix))) continue;
      const registry = ["safe-fs", "safe-js", "safe-bash"].includes(dependency.directory)
        ? "https://registry.npmjs.org/" : "https://npm.pkg.github.com/";
      requests.set(dependency.name, { name: dependency.name, registry });
      edits.push({ entry, field, name, pin, dependency, registry });
    }
  }
  const checkSafeVersions = !dependencyName || ["safe-fs", "safe-bash"].includes(names.get(dependencyName).directory);
  for (const directory of checkSafeVersions ? ["safe-fs", "safe-bash"] : []) {
    const name = "@poe-platform/" + directory;
    requests.set(name, { name, registry: "https://registry.npmjs.org/" });
  }
  const queue = [...requests.values()];
  const releases = new Map();
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
    while (queue.length) {
      const { name, registry } = queue.pop();
      const release = await metadata(name, registry);
      assert.ok(release.name === name && semver.valid(release.version), "Invalid registry metadata for " + name);
      releases.set(name, release);
    }
  }));
  if (checkSafeVersions) {
    const safeVersions = ["safe-fs", "safe-bash"].map(name => releases.get("@poe-platform/" + name).version);
    assert.equal(safeVersions[0], safeVersions[1], "SafeFS and Safe Bash must have matching versions; retry after the coordinated release finishes");
  }
  const changes = [];
  for (const { entry, field, name, pin, dependency, registry } of edits) {
    const release = releases.get(dependency.name);
    const version = pin.startsWith("npm:") ? pin.slice(pin.lastIndexOf("@") + 1)
      : pin.startsWith("https://") ? new URL(pin).pathname.split("/").at(-1).slice(dependency.directory.length + 1, -4) : pin;
    const current = semver.minVersion(version);
    assert.ok(!current || !semver.gt(current, release.version), name + " has a newer pin than the registry latest version");
    let next = `npm:${dependency.name}@${release.version}`;
    if (registry === "https://registry.npmjs.org/") {
      const url = `https://registry.npmjs.org/${dependency.name}/-/${dependency.directory}-${release.version}.tgz`;
      assert.equal(release.dist?.tarball, url, "Invalid npm tarball metadata for " + dependency.name);
      next = url;
      // A nested public dependency otherwise inherits the private scope registry.
      // Keep its published version, even when the aggregate selects a newer one.
      for (const [child, version] of Object.entries(release.dependencies ?? {})) {
        if (!["safe-fs", "safe-js", "safe-bash"].includes(names.get(child)?.directory)) continue;
        assert.ok(semver.valid(version), "Expected an exact public dependency pin: " + child);
        const overrides = entry.manifest.overrides ??= {};
        const parent = overrides[name] ??= {};
        assert.equal(typeof parent, "object", "Cannot merge dependency overrides for " + name);
        const tarball = `${registry}${child}/-/${child.split("/").at(-1)}-${version}.tgz`;
        const selector = `${child}@${version}`;
        if (parent[selector] !== tarball) {
          parent[selector] = tarball;
          changes.push(`${path.relative(root, entry.file)}: ${name} → ${child} ${tarball}`);
        }
      }
    }
    if (pin !== next) {
      entry.manifest[field][name] = next;
      for (const selector of new Set([name, dependency.name])) {
        if (entry.manifest.overrides?.[selector] === pin) entry.manifest.overrides[selector] = next;
      }
      changes.push(`${path.relative(root, entry.file)}: ${name} ${pin} → ${next}`);
    }
    const profile = entry.manifest.poeCode?.integration?.privateWorkspaces?.[name];
    if (profile) {
      profile.version = release.version;
      profile.dependencies = release.dependencies ?? {};
      profile.devDependencies = release.devDependencies ?? {};
    }
  }
  const changed = [...selected].filter(entry => JSON.stringify(JSON.parse(entry.original)) !== JSON.stringify(entry.manifest));
  for (const entry of changed) {
    assert.equal(fs.readFileSync(entry.file, "utf8"), entry.original, "Manifest changed during registry lookup: " + entry.file);
  }
  for (const entry of changed) fs.writeFileSync(entry.file, JSON.stringify(entry.manifest, null, 2) + "\n");
  const rootManifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const locks = changed.map(entry => path.dirname(entry.file)).filter(directory => fs.existsSync(path.join(directory, "package-lock.json")));
  if (changed.some(entry => (rootManifest.workspaces ?? []).some(pattern => path.matchesGlob("packages/" + entry.directory, pattern)))) locks.unshift(root);
  for (const directory of new Set(locks)) await refreshLock(directory);
  return changes;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(process.argv.length === 2 || process.argv.length === 3, "Usage: npm run update:safe-bash -- [dependency-name]");
  const root = fileURLToPath(new URL("../", import.meta.url));
  let githubToken;
  const changes = await updatePublishedPackages(root, async (name, registry) => {
    const headers = {};
    if (registry === "https://npm.pkg.github.com/") {
      githubToken ??= process.env.GH_PACKAGES_TOKEN || process.env.NODE_AUTH_TOKEN || execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      headers.authorization = "Bearer " + githubToken;
    }
    const response = await fetch(registry + encodeURIComponent(name), { headers });
    assert.ok(response.ok, `${name}: registry lookup failed (${response.status})`);
    const packument = await response.json();
    const release = packument.versions?.[packument["dist-tags"]?.latest];
    assert.ok(release, "No published latest version for " + name);
    return release;
  }, directory => {
    const modules = path.join(directory, "node_modules");
    if (fs.lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(modules);
    execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--@poe-platform:registry=https://npm.pkg.github.com"], {
      cwd: directory, stdio: "inherit", env: { ...process.env, ...(githubToken ? { GH_PACKAGES_TOKEN: githubToken, NODE_AUTH_TOKEN: githubToken } : {}) }
    });
  }, process.argv[2]);
  console.log(changes.join("\n") || "Safe Bash package pins are already current.");
  if (changes.length) console.log("Updated Safe Bash package pins and affected locks. Run the affected package checks before pushing.");
}
