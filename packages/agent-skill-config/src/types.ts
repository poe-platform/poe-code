import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { MutationObservers } from "@poe-code/config-mutations";
import type { SkillScope } from "./configs.js";

export interface ApplyOptions {
  fs: FuseFileSystem;
  homeDir: string;
  cwd: string;
  scope?: SkillScope;
  dryRun?: boolean;
  observers?: MutationObservers;
}

export interface SkillFile {
  /** Skill folder name */
  name: string;
  /** Content to write to SKILL.md */
  content: string;
}
