import path from "node:path";
import { parse as parseToml } from "smol-toml";

export function cargoInputDirectories(root, workspace, fileSystem) {
  const directories = new Set();
  const visit = manifest => {
    const relative = path.relative(root, path.dirname(manifest));
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return false;
    const directory = relative.split(path.sep).join("/");
    if (directories.has(directory)) return true;
    directories.add(directory);
    let parsed;
    try {
      if (fileSystem.realpathSync(manifest) !== manifest) return false;
      parsed = parseToml(fileSystem.readFileSync(manifest, "utf8"));
    }
    catch { return false; }
    // These need Cargo's workspace/override resolution, not a partial path graph.
    if (parsed.patch || parsed.replace || parsed.package?.workspace
      || Object.values(parsed.package ?? {}).some(value => value?.workspace)
      || Object.keys(parsed.workspace ?? {}).some(key => key !== "resolver")) return false;
    for (const table of [parsed, ...Object.values(parsed.target ?? {})]) {
      for (const kind of ["dependencies", "build-dependencies", "dev-dependencies"]) {
        for (const dependency of Object.values(table[kind] ?? {})) {
          if (dependency.workspace) return false;
          if (typeof dependency.path === "string"
            && !visit(path.resolve(path.dirname(manifest), dependency.path, "Cargo.toml"))) return false;
        }
      }
    }
    return true;
  };
  for (const filename of ["Cargo.toml", "bindings/Cargo.toml"]) {
    const manifest = path.join(root, workspace, filename);
    if (fileSystem.existsSync(manifest) && !visit(manifest)) return null;
  }
  return directories;
}
