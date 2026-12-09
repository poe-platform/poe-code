import { openDefaultFileSystem, cwd } from "#harness-platform";
import { posixPath, readFuseDirectory, type FuseDirectoryEntry } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { joinPath as join } from "@poe-code/safe-fs/runtime-core";
import { hasOwnErrorCode } from "../error-codes.js";
import { MissingPairError, resolvePair, type HarnessPair } from "../loader/pair.js";
function isMissingDirectory(error: unknown): boolean {
    return hasOwnErrorCode(error, "ENOENT") || hasOwnErrorCode(error, "ENOTDIR");
}
export async function discoverHarnesses(rootDir: string, inputFs?: FuseFileSystem): Promise<HarnessPair[]> {
    const fs = inputFs ?? await openDefaultFileSystem("/");
    let failed = false;
    try {
        let entries: FuseDirectoryEntry[];
        try {
            entries = await readFuseDirectory(fs, inputFs ? rootDir : posixPath.resolve(cwd(), rootDir));
        }
        catch (error) {
            if (isMissingDirectory(error)) {
                return [];
            }
            throw error;
        }
        const pairs: HarnessPair[] = [];
        for (const entry of entries) {
            if (entry.type !== "directory")
                continue;
            const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name);
            try {
                const pair = await resolvePair(inputFs ? join(rootDir, name, `${name}.md`) : posixPath.resolve(cwd(), rootDir, name, `${name}.md`), fs);
                pairs.push({ ...pair, mdPath: join(rootDir, name, `${name}.md`), ajsPath: join(rootDir, name, `${name}.ajs`) });
            }
            catch (error) {
                if (error instanceof MissingPairError) {
                    continue;
                }
                throw error;
            }
        }
        return pairs.sort((left, right) => left.basename.localeCompare(right.basename));
    }
    catch (error) {
        failed = true;
        throw error;
    }
    finally {
        if (!inputFs)
            await fs.destroy().catch(error => { if (!failed)
                throw error; });
    }
}
