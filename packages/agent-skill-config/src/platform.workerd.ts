export { posixPath as nativePath } from "@poe-platform/safe-fs/runtime-core";
export function homedir(): string { throw new Error("Skills require an explicit homeDir in Workers."); }
