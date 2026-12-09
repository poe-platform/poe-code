import { statFusePath, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { posixPath as path } from "@poe-code/safe-fs/runtime-core";
import { hasOwnErrorCode } from "./error-codes.js";
import type { SkillRuntimeOptions } from "./resolve-skill-reference-async.js";

export interface DiscoveredSkill {
  name: string;
  file: string;
  content: string;
}

/** Load user and .system SKILL.md files exclusively through the supplied capability. */
export async function discoverSkillsAsync(
  directories: readonly string[],
  options: SkillRuntimeOptions
): Promise<DiscoveredSkill[]> {
  const paths = path;
  const fs = options.fs;
  const skills: DiscoveredSkill[] = [];
  const seen = new Set<string>();
  for (const directory of directories) {
    const directoryRoot = paths.resolve(options.cwd, directory);
    for (const root of [directoryRoot, paths.join(directoryRoot, ".system")]) {
      options.signal?.throwIfAborted();
      let names: string[];
      try {
        const stat = await statFusePath(fs, root, { signal: options.signal, followFinal: false });
        const symbolic = stat.type === "symlink";
        if (symbolic) throw new Error(`Skill directory must not be a symbolic link: ${root}`);
        const entries = await (
          await readFuseDirectory(fs, root, { signal: options.signal })
        ).map((entry) => new TextDecoder().decode(entry.name));
        names = entries;
      } catch (error) {
        if (hasOwnErrorCode(error, "ENOENT")) continue;
        throw error;
      }
      for (const name of names.sort()) {
        options.signal?.throwIfAborted();
        const folder = paths.join(root, name);
        const stat = await statFusePath(fs, folder, { signal: options.signal, followFinal: false });
        const isDirectory = stat.type === "directory";
        if (!isDirectory) continue;
        const file = paths.join(folder, "SKILL.md");
        if (seen.has(file)) continue;
        try {
          const fileStat = await statFusePath(fs, file, {
            signal: options.signal,
            followFinal: false
          });
          const isFile = fileStat.type === "file";
          if (!isFile) throw new Error(`Skill file must be a regular file: ${file}`);
          const raw = await readFuseFile(fs, file, { signal: options.signal });
          options.signal?.throwIfAborted();
          const content = new TextDecoder().decode(raw);
          skills.push({ name, file, content });
          seen.add(file);
        } catch (error) {
          if (hasOwnErrorCode(error, "ENOENT")) continue;
          throw error;
        }
      }
    }
  }
  return skills;
}
