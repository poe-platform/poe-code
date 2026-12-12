import { posixPath } from "@poe-platform/safe-fs/contracts";

export const path: typeof posixPath = {
  ...posixPath,
  resolve(...paths: string[]): string {
    return posixPath.resolve(globalThis.process?.cwd?.() ?? "/", ...paths);
  }
};
