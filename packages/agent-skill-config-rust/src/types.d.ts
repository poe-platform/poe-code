import type {MutationObservers}from'./mutations/execution.js';
import type {FuseFileSystem}from"@poe-platform/safe-fs/contracts";
import type {SkillScope}from'./configs.js';
export interface ApplyOptions{fs:FuseFileSystem;homeDir:string;cwd:string;scope?:SkillScope;dryRun?:boolean;observers?:MutationObservers;}
export interface SkillFile{name:string;content:string;}
