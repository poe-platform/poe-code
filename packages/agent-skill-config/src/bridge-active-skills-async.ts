import {
  statFusePath,
  readFuseDirectory,
  readFuseFile,
  mkdirFusePath,
  readFuseFileStream,
  writeFuseFile,
  removeFusePath,
  rmdirFusePath
} from "@poe-platform/safe-fs/runtime-core";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs";
import { getAgentConfig, resolveAgentSupport, resolveSkillDir } from "./configs.js";
import { hasOwnErrorCode } from "./error-codes.js";
import { appendExcludeBlockAsync, removeExcludeBlockAsync } from "./git-exclude-async.js";
import {
  resolveSkillReferenceAsync,
  type SkillRuntimeOptions
} from "./resolve-skill-reference-async.js";
import type { BridgeEntry, BridgeManifest, BridgeWarningKind } from "./bridge-active-skills.js";

type OwnedTarget = {
  token: string;
  fingerprint: string;
  sourceFingerprint: string;
  sourcePath: string;
  references: number;
  createdParents: string[];
};
type ManifestState = {
  fs: FuseFileSystem;
  cleaned: boolean;
  blockId?: string;
  entries: BridgeEntry[];
};
const providers = new WeakMap<
  FuseFileSystem,
  {
    targets: Map<string, OwnedTarget>;
    queue: Promise<unknown>;
    manifests: Map<string, ManifestState>;
  }
>();
const manifests = new WeakMap<BridgeManifest, ManifestState>();
const ownerFile = ".poe-code-bridge-owner";

// Serialize ownership and excludes within each provider; separate providers never share paths or claims.
async function exclusive<T>(
  fs: FuseFileSystem,
  action: (targets: Map<string, OwnedTarget>) => Promise<T>
): Promise<T> {
  let state = providers.get(fs);
  if (!state) {
    state = { targets: new Map(), queue: Promise.resolve(), manifests: new Map() };
    providers.set(fs, state);
  }
  const result = state.queue.then(() => action(state.targets));
  state.queue = result.catch(() => undefined);
  return result;
}

async function operations(options: SkillRuntimeOptions) {
  const fs = options.fs;
  async function exists(target: string): Promise<boolean> {
    try {
      await statFusePath(fs, target, { signal: options.signal, followFinal: false });
      return true;
    } catch (error) {
      options.signal?.throwIfAborted();
      if (hasOwnErrorCode(error, "ENOENT")) return false;
      throw error;
    }
  }
  async function inspect(target: string): Promise<void> {
    let current = target;
    while (true) {
      try {
        if (
          (await statFusePath(fs, current, { signal: options.signal, followFinal: false })).type ===
          "symlink"
        )
          throw new Error(`Refusing to bridge through symbolic link: ${current}`);
      } catch (error) {
        options.signal?.throwIfAborted();
        if (!hasOwnErrorCode(error, "ENOENT")) throw error;
      }
      const parent = path.dirname(current);
      if (current === parent) break;
      current = parent;
    }
  }
  async function fingerprint(target: string): Promise<string> {
    const hash = sha256.create();
    async function visit(current: string, relative: string): Promise<void> {
      const stat = await statFusePath(fs, current, { signal: options.signal, followFinal: false });
      if (stat.type === "directory") {
        hash.update(new TextEncoder().encode(`d:${relative}\n`));
        for (const name of (
          await (
            await readFuseDirectory(fs, current, { signal: options.signal })
          ).map((entry) => new TextDecoder().decode(entry.name))
        ).sort())
          await visit(path.join(current, name), path.join(relative, name));
      } else if (stat.type === "file") {
        hash.update(new TextEncoder().encode(`f:${relative}\n`));
        hash.update(await readFuseFile(fs, current, { signal: options.signal }));
      } else throw new Error(`Unsupported skill entry or symbolic link: ${current}`);
    }
    await visit(target, ".");
    return bytesToHex(hash.digest());
  }
  async function copy(source: string, target: string): Promise<void> {
    await mkdirFusePath(fs, target, { signal: options.signal });
    for (const entry of await readFuseDirectory(fs, source, { signal: options.signal })) {
      const from = path.join(source, new TextDecoder().decode(entry.name)),
        to = path.join(target, new TextDecoder().decode(entry.name));
      if (entry.type === "directory") await copy(from, to);
      else if (entry.type === "file")
        await writeFuseFile(fs, to, readFuseFileStream(fs, from, { signal: options.signal }), {
          signal: options.signal,
          mode: ((await statFusePath(fs, from, { signal: options.signal })).mode ?? 0o666) & 0o7777
        });
      else throw new Error(`Unsupported skill entry or symbolic link: ${from}`);
    }
  }
  async function remove(target: string, parents: string[]): Promise<void> {
    await inspect(target);
    await removeFusePath(fs, target, { signal: options.signal, recursive: true, force: true });
    for (const parent of [...parents].reverse()) {
      try {
        await rmdirFusePath(fs, parent, { signal: options.signal });
      } catch (error) {
        options.signal?.throwIfAborted();
        if (!["ENOENT", "ENOTEMPTY", "EEXIST"].some((code) => hasOwnErrorCode(error, code)))
          throw error;
      }
    }
  }
  async function unchanged(target: string, owned: OwnedTarget): Promise<boolean> {
    if (!(await exists(target))) return false;
    await inspect(target);
    try {
      return (
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(
          await readFuseFile(fs, path.join(target, ownerFile), { signal: options.signal })
        ) === owned.token && (await fingerprint(target)) === owned.fingerprint
      );
    } catch (error) {
      options.signal?.throwIfAborted();
      if (hasOwnErrorCode(error, "ENOENT")) return false;
      throw error;
    }
  }
  return { fs, exists, inspect, fingerprint, copy, remove, unchanged };
}

export async function bridgeActiveSkillsAsync(
  spawnAgentId: string,
  refs: string[],
  runId: string,
  options: SkillRuntimeOptions
): Promise<BridgeManifest> {
  return exclusive(options.fs, async (targets) => {
    const config = getAgentConfig(spawnAgentId),
      support = resolveAgentSupport(spawnAgentId);
    if (!config || support.status !== "supported")
      throw new Error(`Unsupported spawn agent: ${spawnAgentId}`);
    const io = await operations(options);
    const resolutions = await Promise.all(
      refs.map((ref) => resolveSkillReferenceAsync(ref, options))
    );
    for (const resolution of resolutions)
      if (resolution.kind !== "resolved")
        throw new Error(`Failed to resolve skill ${resolution.ref}: ${resolution.kind}`);
    const manifest: BridgeManifest = {
      bridgeId: crypto.randomUUID(),
      spawnAgentId,
      cwd: options.cwd,
      runId,
      entries: [],
      warnings: []
    };
    const state: ManifestState = { fs: options.fs, cleaned: false, entries: manifest.entries };
    manifests.set(manifest, state);
    const claimed = new Set<string>();
    try {
      for (const source of resolutions) {
        if (source.kind !== "resolved") continue;
        const target = path.join(
          resolveSkillDir(config, "local", options.cwd, options.homeDir, path),
          source.name
        );
        const globalTarget = path.join(
          resolveSkillDir(config, "global", options.cwd, options.homeDir, path),
          source.name
        );
        let collision: BridgeWarningKind | undefined;
        if (claimed.has(target)) collision = "intra-batch-collision";
        else if (source.sourceAgentId === support.id) collision = "self-reference";
        await io.inspect(source.sourcePath);
        const sourceFingerprint = await io.fingerprint(source.sourcePath);
        const owned = targets.get(target);
        if (
          !collision &&
          owned &&
          owned.sourcePath === source.sourcePath &&
          owned.sourceFingerprint === sourceFingerprint &&
          (await io.unchanged(target, owned))
        ) {
          owned.references++;
          claimed.add(target);
          manifest.entries.push({
            ref: source.ref,
            sourcePath: source.sourcePath,
            targetPath: target,
            createdParents: []
          });
          continue;
        }
        if (!collision && (await io.exists(target))) collision = "local-collision";
        if (!collision && (await io.exists(globalTarget))) collision = "global-collision";
        if (collision) {
          const conflictingPath = collision === "global-collision" ? globalTarget : target;
          manifest.warnings.push({
            kind: collision,
            ref: source.ref,
            sourcePath: source.sourcePath,
            conflictingPath,
            message: `Skipping ${source.ref}: ${collision} at ${conflictingPath}.`
          });
          continue;
        }
        await io.inspect(target);
        const parents: string[] = [];
        let parent = path.dirname(target);
        while (!(await io.exists(parent))) {
          parents.unshift(parent);
          parent = path.dirname(parent);
        }
        await mkdirFusePath(io.fs, path.dirname(target), {
          signal: options.signal,
          recursive: true
        });
        let created = false;
        try {
          // Exclusive directory creation protects a preexisting target from rollback.
          await mkdirFusePath(io.fs, target, { signal: options.signal });
          created = true;
          for (const entry of await readFuseDirectory(io.fs, source.sourcePath, {
            signal: options.signal
          })) {
            const from = path.join(source.sourcePath, new TextDecoder().decode(entry.name)),
              to = path.join(target, new TextDecoder().decode(entry.name));
            if (entry.type === "directory") await io.copy(from, to);
            else if (entry.type === "file")
              await writeFuseFile(
                io.fs,
                to,
                readFuseFileStream(io.fs, from, { signal: options.signal }),
                {
                  signal: options.signal,
                  mode:
                    ((await statFusePath(io.fs, from, { signal: options.signal })).mode ?? 0o666) &
                    0o7777
                }
              );
            else throw new Error(`Unsupported skill entry or symbolic link: ${from}`);
          }
          const token = crypto.randomUUID();
          await writeFuseFile(
            io.fs,
            path.join(target, ownerFile),
            new TextEncoder().encode(token),
            { signal: options.signal, flag: "wx" }
          );
          const fingerprint = await io.fingerprint(target);
          targets.set(target, {
            token,
            fingerprint,
            sourceFingerprint,
            sourcePath: source.sourcePath,
            references: 1,
            createdParents: parents
          });
          claimed.add(target);
          manifest.entries.push({
            ref: source.ref,
            sourcePath: source.sourcePath,
            targetPath: target,
            createdParents: parents
          });
        } catch (error) {
          if (created)
            await (await operations({ ...options, signal: undefined })).remove(target, parents);
          throw error;
        }
      }
      state.blockId = await appendExcludeBlockAsync(
        options,
        runId,
        manifest.entries.map((entry) => path.relative(options.cwd, entry.targetPath))
      );
      if (state.blockId) manifest.excludeBlockId = state.blockId;
      providers.get(options.fs)!.manifests.set(manifest.bridgeId!, state);
      return manifest;
    } catch (error) {
      await release(manifest.entries, targets, await operations({ ...options, signal: undefined }));
      throw error;
    }
  });
}

async function release(
  entries: BridgeEntry[],
  targets: Map<string, OwnedTarget>,
  io: Awaited<ReturnType<typeof operations>>
): Promise<void> {
  for (const entry of [...entries].reverse()) {
    const owned = targets.get(entry.targetPath);
    if (!owned) continue;
    if (owned.references > 1) {
      owned.references--;
      continue;
    }
    if (await io.unchanged(entry.targetPath, owned))
      await io.remove(entry.targetPath, owned.createdParents);
    targets.delete(entry.targetPath);
  }
}

export async function cleanupBridgedSkillsAsync(
  manifest: BridgeManifest,
  options: SkillRuntimeOptions
): Promise<void> {
  const original = manifests.get(manifest);
  if (original && original.fs !== options.fs)
    throw new Error("Bridge manifest filesystem conflicts with cleanup filesystem");
  await exclusive(options.fs, async (targets) => {
    const state =
      original ??
      (manifest.bridgeId ? providers.get(options.fs)!.manifests.get(manifest.bridgeId) : undefined);
    if (!state || state.cleaned) return;
    if (state.blockId) await removeExcludeBlockAsync(options, state.blockId);
    await release(state.entries, targets, await operations(options));
    state.cleaned = true;
    if (manifest.bridgeId) providers.get(options.fs)!.manifests.delete(manifest.bridgeId);
  });
}
