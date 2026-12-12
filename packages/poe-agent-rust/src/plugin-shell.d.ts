import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { AgentPlugin } from "./plugin-types.js";
import type { ToolContext } from "./types.js";
import type { PluginSpec } from "./plugin-spec.js";
type RunCommandOptions = {
  signal: AbortSignal;
  timeoutMs: number;
  notify?: ToolContext["notify"];
};
type RunCommandFn = (command: string, cwd: string, options: RunCommandOptions) => Promise<string>;
type ShellPluginOptions = {
  cwd?: string;
  allowedPaths?: string[];
  fs?: FuseFileSystem;
  runCommand?: RunCommandFn;
};
export type ShellPluginConfigOptions = Pick<ShellPluginOptions, "cwd" | "allowedPaths">;
declare const shellPlugin: (options?: ShellPluginOptions) => AgentPlugin;
export default shellPlugin;
export declare const spec: PluginSpec<ShellPluginConfigOptions>;
