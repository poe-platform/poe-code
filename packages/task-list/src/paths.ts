import { posixPath } from "@poe-code/safe-fs/contracts";

export const path: typeof posixPath = {
  ...posixPath,
  resolve(...parts: string[]): string {
    return posixPath.resolve(globalThis.process?.cwd?.() ?? "/", ...parts);
  }
};
