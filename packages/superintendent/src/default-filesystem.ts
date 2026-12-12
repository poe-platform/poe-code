export { openRealFuseFileSystem as openDefaultFileSystem } from "@poe-platform/safe-fs/fs/real";
export function defaultCwd(): string {
  return process.cwd();
}
export function defaultHome(): string {
  return process.env.HOME ?? process.env.USERPROFILE ?? process.cwd();
}
