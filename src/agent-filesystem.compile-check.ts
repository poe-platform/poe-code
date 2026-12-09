import type { AgentOptions, AgentRuntime, PluginApi, ToolContext } from "./agent.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import type { InstallSkillOptions } from "./skills.js";

type Assert<T extends true> = T;
export type SharedProviderContract = Assert<
  FuseFileSystem extends NonNullable<AgentOptions["fs"]> ? true : false
>;
export type SetupProviderContract = Assert<PluginApi["fs"] extends FuseFileSystem ? true : false>;
export type ToolRuntimeContract = Assert<
  NonNullable<ToolContext["runtime"]> extends AgentRuntime ? true : false
>;
export type SkillProviderContract = Assert<
  FuseFileSystem extends NonNullable<InstallSkillOptions["fs"]> ? true : false
>;

import type { agent, skillsPlugin } from "./agent.js";
export type PublicAgentOptionsContract = Assert<
  AgentOptions extends NonNullable<Parameters<typeof agent>[0]> ? true : false
>;
export type PublicSkillCatalogContract = Assert<
  { directories: string[] } extends NonNullable<Parameters<typeof skillsPlugin>[0]> ? true : false
>;
