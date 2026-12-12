import { hostProcess } from "#agent-platform";
import { hostEnvironment as os, nativePath as path } from "#agent-platform";
import { openRealFuseFileSystem } from "#agent-platform";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";

export type AgentOptions = {
  fs?: FuseFileSystem;
  cwd?: string;
  homeDir?: string;
};

export type AgentRuntime = {
  readonly fs: FuseFileSystem;
  readonly cwd: string;
  readonly homeDir: string;
  readonly signal: AbortSignal;
  readonly customFs: boolean;
};

export function createAgentRuntime(
  options: AgentOptions & { fs: FuseFileSystem; customFs?: boolean },
  signal: AbortSignal
): AgentRuntime {
  const customFs = options.customFs ?? options.fs !== undefined;
  const paths = customFs ? path.posix : path;
  const cwd = paths.resolve(
    customFs ? "/" : hostProcess.cwd(),
    options.cwd ?? (customFs ? "/" : hostProcess.cwd())
  );
  const fs = options.fs;
  return Object.freeze({
    fs,
    cwd,
    homeDir: paths.resolve(cwd, options.homeDir ?? (customFs ? "/" : os.homedir())),
    signal,
    customFs
  });
}

/** Per-plugin storage cannot widen an explicitly configured agent filesystem. */
export function resolvePluginFileSystem(runtime: AgentRuntime | undefined, fs?: FuseFileSystem): FuseFileSystem | undefined {
  if (runtime?.customFs && fs !== undefined && fs !== runtime.fs) {
    throw new Error("Plugin filesystem conflicts with the configured agent filesystem. Remove the per-plugin fs option.");
  }
  return fs ?? runtime?.fs;
}

export async function withPluginFileSystem<T>(runtime: AgentRuntime | undefined, supplied: FuseFileSystem | undefined,
  operation: (fs: FuseFileSystem) => Promise<T>): Promise<T> {
  const borrowed = resolvePluginFileSystem(runtime, supplied);
  const fs = borrowed ?? await openRealFuseFileSystem("/");
  let failed = false;
  try { return await operation(fs); }
  catch (error) { failed = true; throw error; }
  finally { if (!borrowed) await fs.destroy().catch(error => { if (!failed) throw error; }); }
}
