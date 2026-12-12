import { statFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import path from "node:path";
import { hasOwnErrorCode } from "./errors.js";
function isNotFoundError(error: unknown): boolean {
    return hasOwnErrorCode(error, "ENOENT");
}
export async function assertPathHasNoSymbolicLinks(fs: FuseFileSystem, targetPath: string): Promise<void> {
    const absolutePath = path.resolve(targetPath);
    const root = path.parse(absolutePath).root;
    let inspectedPath = root;
    for (const segment of absolutePath.slice(root.length).split(path.sep).filter(Boolean)) {
        inspectedPath = path.join(inspectedPath, segment);
        try {
            if ((await statFusePath(fs, inspectedPath, { followFinal: false })).type === "symlink") {
                throw new Error(`Refusing to use path containing symbolic link: ${targetPath}`);
            }
        }
        catch (error) {
            if (isNotFoundError(error)) {
                return;
            }
            throw error;
        }
    }
}
