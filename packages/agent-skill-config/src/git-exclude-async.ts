import {
  statFusePath,
  readFuseFile,
  mkdirFusePath,
  writeFuseFile,
  renameFusePath,
  removeFusePath
} from "@poe-platform/safe-fs/runtime-core";
import type { SkillRuntimeOptions } from "./resolve-skill-reference-async.js";
import { posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import { hasOwnErrorCode } from "./error-codes.js";
import { assertSingleLine, appendBlock, removeBlock, nextBlockId } from "./exclude-text.js";
const defaultMarkerPrefix = "poe-code-spawn-skills";
const pendingMutations = new WeakMap<SkillRuntimeOptions["fs"], Promise<unknown>>();

async function findExcludePath(options: SkillRuntimeOptions): Promise<string | undefined> {
  const fs = options.fs;
  let directory = options.cwd;
  while (true) {
    const gitPath = path.join(directory, ".git");
    try {
      const stat = await statFusePath(fs, gitPath, { signal: options.signal, followFinal: false });
      if (stat.type === "symlink") throw new Error("Refusing symbolic Git directory");
      if (stat.type === "directory") return path.join(gitPath, "info/exclude");
      const contents = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        await readFuseFile(fs, gitPath, { signal: options.signal })
      );
      if (!contents.startsWith("gitdir: ")) throw new Error("Invalid Git directory file");
      const gitDir = path.resolve(directory, contents.slice(8).trim());
      return path.join(gitDir, "info/exclude");
    } catch (error) {
      if (!hasOwnErrorCode(error, "ENOENT")) throw error;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

async function mutateExclude(
  options: SkillRuntimeOptions,
  transform: (content: string | undefined) => { content: string; blockId?: string } | undefined
): Promise<string | undefined> {
  const result = (pendingMutations.get(options.fs) ?? Promise.resolve()).then(async () => {
    const excludePath = await findExcludePath(options);
    if (!excludePath) return undefined;
    const fs = options.fs;
    let content: string | undefined;
    try {
      content = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        await readFuseFile(fs, excludePath, { signal: options.signal })
      );
    } catch (error) {
      if (!hasOwnErrorCode(error, "ENOENT")) throw error;
    }
    const result = transform(content);
    if (!result) return undefined;
    // Inspect all ancestors before mutation; never follow symlinks in Git metadata.
    let current = excludePath;
    while (true) {
      try {
        if (
          (await statFusePath(fs, current, { signal: options.signal, followFinal: false })).type ===
          "symlink"
        )
          throw new Error("Refusing symbolic Git exclude path");
      } catch (error) {
        if (!hasOwnErrorCode(error, "ENOENT")) throw error;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    await mkdirFusePath(fs, path.dirname(excludePath), { signal: options.signal, recursive: true });
    const temporary = `${excludePath}.${crypto.randomUUID()}.tmp`;
    let created = false;
    try {
      await writeFuseFile(fs, temporary, new TextEncoder().encode(result.content), {
        signal: options.signal,
        flag: "wx"
      });
      created = true;
      await renameFusePath(fs, temporary, excludePath, { signal: options.signal });
    } catch (error) {
      if (created || !hasOwnErrorCode(error, "EEXIST")) {
        await removeFusePath(fs, temporary, { force: true }).catch(() => undefined);
      }
      throw error;
    }
    return result.blockId;
  });
  pendingMutations.set(
    options.fs,
    result.catch(() => undefined)
  );
  return result;
}

export async function appendExcludeBlockAsync(
  options: SkillRuntimeOptions,
  runId: string,
  entries: string[],
  opts?: { markerPrefix?: string }
): Promise<string | undefined> {
  const prefix = opts?.markerPrefix ?? defaultMarkerPrefix;
  assertSingleLine(runId, "runId");
  assertSingleLine(prefix, "markerPrefix");
  for (const entry of entries) assertSingleLine(entry, "exclude entry");
  return mutateExclude(options, (content) => {
    const blockId = nextBlockId(content, runId, prefix);
    return { content: appendBlock(content, blockId, entries, prefix), blockId };
  });
}

export async function removeExcludeBlockAsync(
  options: SkillRuntimeOptions,
  runId: string,
  opts?: { markerPrefix?: string }
): Promise<void> {
  const prefix = opts?.markerPrefix ?? defaultMarkerPrefix;
  assertSingleLine(runId, "runId");
  assertSingleLine(prefix, "markerPrefix");
  await mutateExclude(options, (content) =>
    content === undefined ? undefined : { content: removeBlock(content, runId, prefix) }
  );
}
