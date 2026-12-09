import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { openDefaultFileSystem, cwd } from "#harness-platform";
import { posixPath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem, FuseStat } from "@poe-code/safe-fs/contracts";
import { basename as pathBasename, dirname, extname, joinPath as join } from "@poe-code/safe-fs/runtime-core";
import { UserError } from "@poe-code/user-error";
import { hasOwnErrorCode } from "../error-codes.js";
export type HarnessPair = {
    ajsPath: string;
    mdPath: string;
    basename: string;
};
type HarnessPairSide = "ajs" | "md";
/**
 * A harness pair is two files sharing a basename, so a missing side is a user
 * mistake, not a system failure. Both kinds and search paths are hard to
 * discover, so the message carries the recovery: the CLI renders `message` only.
 */
export class MissingPairError extends UserError {
    readonly side: HarnessPairSide;
    readonly path: string;
    constructor(side: HarnessPairSide, path: string) {
        super(`Missing harness ${side} file: ${path}\n` +
            "Run `poe-code harness list` to see available harnesses, " +
            "or `poe-code harness new <name>` to scaffold this pair.");
        this.side = side;
        this.path = path;
    }
}
export class InvalidPairExtensionError extends Error {
    readonly extension: string;
    readonly path: string;
    constructor(path: string, extension: string) {
        super(`Harness pair input must be a .md or .ajs file: ${path}`);
        this.name = "InvalidPairExtensionError";
        this.extension = extension;
        this.path = path;
    }
}
export async function resolvePair(inputPath: string, inputFs?: FuseFileSystem): Promise<HarnessPair> {
    const extension = extname(inputPath);
    if (extension !== ".md" && extension !== ".ajs") {
        throw new InvalidPairExtensionError(inputPath, extension);
    }
    const fs = inputFs ?? await openDefaultFileSystem("/");
    let failed = false;
    try {
        const pairBasename = pathBasename(inputPath, extension);
        const pairDir = dirname(inputPath);
        const pair: HarnessPair = {
            ajsPath: join(pairDir, `${pairBasename}.ajs`),
            mdPath: join(pairDir, `${pairBasename}.md`),
            basename: pairBasename
        };
        const checks: Array<{
            side: HarnessPairSide;
            path: string;
        }> = extension === ".md"
            ? [
                { side: "md", path: pair.mdPath },
                { side: "ajs", path: pair.ajsPath }
            ]
            : [
                { side: "ajs", path: pair.ajsPath },
                { side: "md", path: pair.mdPath }
            ];
        for (const check of checks) {
            let stat: FuseStat;
            try {
                stat = await statFusePath(fs, inputFs ? check.path : posixPath.resolve(cwd(), check.path));
            }
            catch (error) {
                if (hasOwnErrorCode(error, "ENOENT")) {
                    throw new MissingPairError(check.side, check.path);
                }
                throw error;
            }
            if (stat.type !== "file") {
                throw new MissingPairError(check.side, check.path);
            }
        }
        return pair;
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
