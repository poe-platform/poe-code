export { openRealFuseFileSystem as openDefaultFileSystem } from "@poe-code/safe-fs/fs/real";
export { default as hostEnvironment } from "node:os";
export { fileURLToPath } from "node:url";
export const cwd = (): string => process.cwd();
