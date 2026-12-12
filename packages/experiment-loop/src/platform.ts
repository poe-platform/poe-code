import "@poe-code/agent-spawn/register-factories";
export { openRealFuseFileSystem as openDefaultFileSystem } from "@poe-platform/safe-fs/fs/real";
export const hostCwd = (): string => process.cwd();
export const hostEnv = (): Record<string, string | undefined> => process.env;
