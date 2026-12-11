import {
  readFuseFile,
  statFusePath,
  readlinkFusePath,
  removeFusePath,
  mkdirFusePath,
  symlinkFusePath,
  writeFuseFile
} from "@poe-platform/safe-fs/runtime-core";
import { posixPath as path } from "@poe-platform/safe-fs";
import { UserError } from "@poe-code/user-error";
import { getAgentConfig, resolveHookPath, type AgentHookConfig } from "./configs.js";
import { hasOwnErrorCode } from "./error-codes.js";
import { assertNoSymbolicLink } from "./path-safety-async.js";
import { type HookRuntimeOptions } from "./filesystem.js";

/** Marks the refusal to clobber a hook file poe-code did not generate. */
export const userAuthoredHookFileCode = "POE_USER_AUTHORED_HOOK_FILE";

export interface SymlinkResult {
  /** Where the symlink was placed. */
  symlinkPath: string;
  /** What the symlink points to. */
  targetPath: string;
  replaced: "none" | "stale-symlink" | "generated-file";
}

type SymlinkScope = "project" | "user";

interface HookHandler {
  statusMessage?: unknown;
}

interface HookGroup {
  hooks?: unknown;
}

interface HooksFile {
  hooks?: unknown;
}

function requireAgentConfig(agentId: string): AgentHookConfig {
  const config = getAgentConfig(agentId);
  if (!config) {
    throw new Error(`No hook configuration found for agent "${agentId}"`);
  }

  return config;
}

function resolveScopedPath(
  config: AgentHookConfig,
  agentId: string,
  cwd: string,
  homeDir: string,
  scope: SymlinkScope
): string {
  const targetPath = resolveHookPath(
    config,
    scope === "project" ? "local" : "global",
    cwd,
    homeDir
  );
  if (!targetPath) {
    throw new Error(`Agent "${agentId}" has no ${scope} hook path`);
  }

  return targetPath;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function isFullyGeneratedFile(filePath: string, io: HookRuntimeOptions): Promise<boolean> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        await readFuseFile(io.fs, filePath, { signal: io.signal })
      )
    );
  } catch {
    return false;
  }

  if (!isRecord(parsed)) {
    return false;
  }

  if (Object.keys(parsed).some((key) => key !== "hooks")) {
    return false;
  }

  const hooks = (parsed as HooksFile).hooks;
  if (!isRecord(hooks)) {
    return false;
  }

  let handlerFound = false;
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups)) {
      return false;
    }

    for (const group of groups) {
      if (!isRecord(group) || !Array.isArray((group as HookGroup).hooks)) {
        return false;
      }

      for (const handler of (group as HookGroup).hooks as unknown[]) {
        if (!isRecord(handler)) {
          return false;
        }

        handlerFound = true;
        const statusMessage = (handler as HookHandler).statusMessage;
        if (
          typeof statusMessage !== "string" ||
          !statusMessage.startsWith("[generated:poe-code:")
        ) {
          return false;
        }
      }
    }
  }

  return handlerFound;
}

export async function symlinkHooks(
  sourceAgentId: string,
  targetAgentId: string,
  cwd: string,
  homeDir: string,
  scope: SymlinkScope,
  runtime: HookRuntimeOptions
): Promise<SymlinkResult> {
  const io = runtime;
  const source = requireAgentConfig(sourceAgentId);
  const target = requireAgentConfig(targetAgentId);

  if (source.format !== target.format) {
    throw new Error(
      `Cannot symlink hook formats "${source.format}" and "${target.format}"; use transformation instead`
    );
  }

  const targetPath = resolveScopedPath(
    source,
    sourceAgentId,
    cwd,
    homeDir,
    sourceAgentId === targetAgentId && scope === "project" ? "user" : scope
  );
  const symlinkPath = resolveScopedPath(target, targetAgentId, cwd, homeDir, scope);
  const symlinkParent = path.dirname(symlinkPath);
  let replaced: SymlinkResult["replaced"] = "none";
  let replacedContents: string | undefined;

  await assertNoSymbolicLink(symlinkParent, { root: cwd }, io);

  try {
    const existing = await statFusePath(io.fs, symlinkPath, {
      signal: io.signal,
      followFinal: false
    });
    if (existing.type === "symlink") {
      if ((await readlinkFusePath(io.fs, symlinkPath, { signal: io.signal })) === targetPath) {
        return { symlinkPath, targetPath, replaced };
      }

      await removeFusePath(io.fs, symlinkPath, { signal: io.signal });
      replaced = "stale-symlink";
    } else if (existing.type === "file" && (await isFullyGeneratedFile(symlinkPath, io))) {
      replacedContents = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        await readFuseFile(io.fs, symlinkPath, { signal: io.signal })
      );
      await removeFusePath(io.fs, symlinkPath, { signal: io.signal });
      replaced = "generated-file";
    } else {
      throw Object.assign(
        new UserError(
          `Refuse to replace user-authored hook file at ${symlinkPath}: it was not generated by poe-code, so replacing it would discard your own hooks. Move or back up that file, pick another scope with --hooks-scope, or use --hooks-strategy auto to skip bridging and keep the file.`
        ),
        { code: userAuthoredHookFileCode }
      );
    }
  } catch (error) {
    if (!hasOwnErrorCode(error, "ENOENT")) {
      throw error;
    }
  }

  try {
    await mkdirFusePath(io.fs, symlinkParent, { signal: io.signal, recursive: true });
    await assertNoSymbolicLink(symlinkParent, { root: cwd }, io);
    await symlinkFusePath(io.fs, targetPath, symlinkPath, { signal: io.signal });
  } catch (error) {
    await restoreGeneratedFile(cwd, symlinkParent, symlinkPath, replacedContents, error, {
      fs: io.fs
    });
    throw error;
  }

  return { symlinkPath, targetPath, replaced };
}

async function restoreGeneratedFile(
  cwd: string,
  symlinkParent: string,
  symlinkPath: string,
  contents: string | undefined,
  originalError: unknown,
  io: HookRuntimeOptions
): Promise<void> {
  if (contents === undefined) {
    return;
  }

  try {
    await assertNoSymbolicLink(symlinkParent, { root: cwd }, io);
    await writeFuseFile(io.fs, symlinkPath, new TextEncoder().encode(contents), {
      signal: io.signal,
      flag: "wx"
    });
  } catch (restoreError) {
    throw new AggregateError(
      [originalError, restoreError],
      [
        `Hook symlink replacement failed: ${formatUnknownError(originalError)}`,
        `Generated hook file restore failed: ${formatUnknownError(restoreError)}`
      ].join(" ")
    );
  }
}

function formatUnknownError(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }

  return String(error);
}
