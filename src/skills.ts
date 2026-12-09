import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { openRealFuseFileSystem } from "@poe-code/safe-fs/fs/real";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import * as os from "node:os";
import * as path from "node:path";
import {
  installSkill as installAgentSkill,
  type InstallSkillResult,
  type SkillScope
} from "@poe-code/agent-skill-config";

export type InstallSkillSource =
  | {
      name: string;
      content: string;
    }
  | {
      name: string;
      file: string;
    };

export interface InstallSkillOptions {
  cwd?: string;
  homeDir?: string;
  scope?: SkillScope;
  dryRun?: boolean;
  fs?: FuseFileSystem;
  signal?: AbortSignal;
}

/**
 * Install arbitrary skill content into an agent's native skill directory.
 *
 * The actual mutation and validation are delegated to poe-code's agent skill
 * configuration machinery, so SDK and CLI installs share the same safety rules.
 */
export async function installSkill(
  agentId: string,
  source: InstallSkillSource,
  options: InstallSkillOptions = {}
): Promise<InstallSkillResult> {
  options.signal?.throwIfAborted();
  const paths = options.fs ? path.posix : path;
  const cwd = options.fs ? paths.resolve("/", options.cwd ?? "/") : (options.cwd ?? process.cwd());
  const homeDir = options.fs
    ? paths.resolve(cwd, options.homeDir ?? "/")
    : (options.homeDir ?? os.homedir());
  const fs = options.fs ?? (await openRealFuseFileSystem("/"));
  let failed = false;
  try {
    const content =
      "content" in source
        ? source.content
        : new TextDecoder("utf-8", { ignoreBOM: true }).decode(
            await readFuseFile(fs, paths.resolve(cwd, source.file), { signal: options.signal })
          );
    return await installAgentSkill(
      agentId,
      { name: source.name, content },
      {
        fs,
        paths,
        cwd,
        homeDir,
        scope: options.scope ?? "local",
        dryRun: options.dryRun
      }
    );
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!options.fs)
      await fs.destroy().catch((error) => {
        if (!failed) throw error;
      });
  }
}

export type { InstallSkillResult, SkillScope };

export {
  resolveSkillReferenceAsync,
  bridgeActiveSkillsAsync,
  cleanupBridgedSkillsAsync
} from "@poe-code/agent-skill-config";
export type {
  SkillRuntimeOptions,
  SkillResolution,
  BridgeManifest
} from "@poe-code/agent-skill-config";
