import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

export function deduplicateBundledPackages(directory) {
  const root = path.resolve(directory), packages = new Map(), pending = [root];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) pending.push(path.join(current, entry.name));
    }
    const parent = path.dirname(current);
    if (path.basename(parent) !== "node_modules"
      && !(path.basename(parent).startsWith("@") && path.basename(path.dirname(parent)) === "node_modules")) continue;
    const filename = path.join(current, "package.json");
    if (fs.lstatSync(filename, { throwIfNoEntry: false })?.isFile()) packages.set(current, JSON.parse(fs.readFileSync(filename, "utf8")));
  }
  // The trailing slash also searches packages named after Node builtins (buffer).
  const resolve = (owner, name) => createRequire(path.join(owner, "package.json")).resolve.paths(name + "/")
    .map(parent => path.join(parent, name))
    .find(candidate => fs.existsSync(path.join(candidate, "package.json")));
  const copies = new Map();
  for (const [nested, manifest] of packages) {
    if (typeof manifest.name !== "string" || typeof manifest.version !== "string") continue;
    const parent = path.basename(path.dirname(nested));
    const name = parent.startsWith("@") ? parent + "/" + path.basename(nested) : path.basename(nested);
    const search = createRequire(path.join(nested, "package.json")).resolve.paths(name + "/").map(parent => path.join(parent, name));
    const outer = search.slice(search.indexOf(nested) + 1).find(candidate => fs.existsSync(path.join(candidate, "package.json")));
    if (!packages.has(outer) || packages.get(outer).name !== manifest.name || packages.get(outer).version !== manifest.version) continue;
    const files = fs.readdirSync(nested, { recursive: true }).sort();
    if (JSON.stringify(files) !== JSON.stringify(fs.readdirSync(outer, { recursive: true }).sort())) continue;
    if (files.every(filename => {
      const left = path.join(nested, filename), right = path.join(outer, filename);
      const original = fs.lstatSync(left), canonical = fs.lstatSync(right);
      return (original.mode & 0o111) === (canonical.mode & 0o111)
        && (original.isDirectory() && canonical.isDirectory()
          || original.isFile() && canonical.isFile() && fs.readFileSync(left).equals(fs.readFileSync(right)));
    })) copies.set(nested, outer);
  }
  // Resolve the entire candidate set together, including cycles and dependencies
  // inside a moved package. Reject candidates until every remaining edge agrees.
  const relocated = location => {
    if (!location) return location;
    for (let parent = location; parent.startsWith(root + path.sep); parent = path.dirname(parent)) {
      if (copies.has(parent)) return relocated(copies.get(parent) + location.slice(parent.length));
    }
    return location;
  };
  let changed;
  do {
    changed = false;
    for (const [nested] of copies) {
      let compatible = true;
      for (const [owner, manifest] of packages) {
        if (owner !== nested && !owner.startsWith(nested + path.sep)) continue;
        for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
          const before = resolve(owner, name), after = resolve(relocated(owner), name);
          if (relocated(before) !== relocated(after)
            || !before && !(Object.hasOwn(manifest.optionalDependencies ?? {}, name) || manifest.peerDependenciesMeta?.[name]?.optional)) compatible = false;
        }
      }
      if (!compatible) { copies.delete(nested); changed = true; }
    }
  } while (changed);
  for (const nested of copies.keys()) fs.rmSync(nested, { recursive: true, force: true });
}
