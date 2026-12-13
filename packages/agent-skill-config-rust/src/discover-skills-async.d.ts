import type {FuseFileSystem} from "@poe-platform/safe-fs";
export type SkillRuntimeOptions = {
  fs: FuseFileSystem;
  cwd: string;
  homeDir: string;
  signal?: AbortSignal;
};
export interface DiscoveredSkill {
  name: string;
  file: string;
  content: string;
}
export declare function discoverSkillsAsync(
  directories: readonly string[],
  options: SkillRuntimeOptions
): Promise<DiscoveredSkill[]>;
