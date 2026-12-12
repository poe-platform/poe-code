import path from "node:path";
import { withPluginFileSystem } from "@poe-code/poe-agent";
import { compareFuseInodes, readFuseDirectory, resolveFusePath, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { native } from "./native.js";
import { hasOwnErrorCode } from "./error-codes.js";

// Keep Rust pattern matching and compare retained inode authority to stop cycles.
export async function globFiles({ pattern, cwd, fs: supplied }) {
  return withPluginFileSystem(undefined, supplied, async fs => {
    const glob = new native.NativeAgentGlob(pattern);
    const staticPath = glob.staticPath();
    if (staticPath !== null) {
      const target = path.resolve(cwd, staticPath);
      try { return (await statFusePath(fs, target)).type === "file" && glob.matches(staticPath) ? [target] : []; }
      catch (error) { if (hasOwnErrorCode(error, "ENOENT") || hasOwnErrorCode(error, "ENOTDIR")) return []; throw error; }
    }
    const base = glob.base(), maxDepth = glob.maxDepth();
    let unescapedBase = "";
    for (let index = 0; index < base.length; index++) {
      if (base[index] === "\\" && index + 1 < base.length) index++;
      unescapedBase += base[index];
    }
    const root = path.resolve(cwd, unescapedBase || "."), files = [];
    let visited = 0;
    async function walk(directory, ancestors, depth) {
      let retained;
      try { retained = await resolveFusePath(fs, directory); }
      catch (error) { if (hasOwnErrorCode(error, "ENOENT") || hasOwnErrorCode(error, "ENOTDIR")) return; throw error; }
      try {
        for (const ancestor of ancestors) {
          const same = await compareFuseInodes(fs, retained.ino, fs, ancestor, {});
          if (same === true) return;
          if (same === undefined) throw new Error("Glob traversal requires native inode identity.");
        }
        const targets = [], candidates = [];
        for (const entry of await readFuseDirectory(fs, "/", { root: retained.ino })) {
          if (++visited > 100_000) throw new Error("Glob traversal exceeds 100000 entries.");
          const target = path.join(directory, new TextDecoder().decode(entry.name));
          const stat = entry.type === "symlink" ? await statFusePath(fs, target).catch(error => {
            if (hasOwnErrorCode(error, "ENOENT")) return undefined;
            throw error;
          }) : entry;
          if (stat?.type === "directory") {
            if (maxDepth === null || depth < maxDepth) await walk(target, [...ancestors, retained.ino], depth + 1);
          } else if (stat?.type === "file") {
            candidates.push(unescapedBase + path.relative(root, target).split(path.sep).join("/"));
            targets.push(target);
          }
        }
        const matched = glob.matchPaths(candidates);
        for (let index = 0; index < matched.length; index++) if (matched[index]) files.push(targets[index]);
      } finally { await retained.forget(); }
    }
    await walk(root, [], 0);
    return [...new Set(files)];
  });
}
