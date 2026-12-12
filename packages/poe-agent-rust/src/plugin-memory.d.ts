import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { AgentPlugin } from "./plugin-types.js";
import type { PluginSpec } from "./plugin-spec.js";
export type MemoryPluginOptions = {
  cwd?: string;
  homeDir?: string;
  fs?: FuseFileSystem;
};
export type MemoryPluginConfigOptions = Pick<MemoryPluginOptions, "cwd" | "homeDir">;
declare const memoryPlugin: (options?: MemoryPluginOptions) => AgentPlugin;
export default memoryPlugin;
export declare const spec: PluginSpec<MemoryPluginConfigOptions>;
