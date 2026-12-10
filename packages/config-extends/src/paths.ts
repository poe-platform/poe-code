import { posixPath } from "@poe-code/safe-fs/contracts";

export const path: typeof posixPath = {
  ...posixPath,
  resolve(...paths: string[]): string {
    return posixPath.resolve(globalThis.process?.cwd?.() ?? "/", ...paths);
  }
};
