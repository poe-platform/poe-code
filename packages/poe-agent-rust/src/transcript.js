import { native } from "./native.js";
const length = value => value.length, difference = (left, right) => left - right;
import nativePath from "node:path";
import { mkdirFusePath, writeFuseFile, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { hasOwnErrorCode } from "./error-codes.js";
export function mapAcpEventToSessionUpdates(event) {
  return native.mapAgentTranscript(event, length, difference);
}
export function createTranscriptWriter(options) {
    const path = options.paths ?? nativePath;
    const join = options.pathJoin ?? path.join;
    const filePath = resolveTranscriptFilePath(options, join);
    let dirEnsured;
    const logDir = path.dirname(filePath);
    const ensureDir = () => {
        if (!dirEnsured) {
            dirEnsured = mkdirFusePath(options.fs, logDir, { recursive: true }).then(() => undefined);
        }
        return dirEnsured;
    };
    return {
        filePath,
        async write(event) {
            const updates = mapAcpEventToSessionUpdates(event);
            if (updates.length === 0)
                return;
            await ensureNoSymbolicLinkPath(options.fs, filePath, path);
            await ensureDir();
            await ensureNoSymbolicLinkPath(options.fs, filePath, path);
            const payload = updates.map(update => `${JSON.stringify(update)}\n`).join("");
            await writeFuseFile(options.fs, filePath, new TextEncoder().encode(payload), { flag: "a", noFollow: true });
        },
        async close() {
            // Each write releases its native file handle.
        },
    };
}
async function ensureNoSymbolicLinkPath(fs, filePath, path) {
    const absolutePath = path.resolve(filePath);
    const root = path.sep === "/" ? "/" : path.parse(absolutePath).root;
    let inspectedPath = root;
    for (const segment of absolutePath.slice(root.length).split(path.sep).filter(Boolean)) {
        inspectedPath = path.join(inspectedPath, segment);
        try {
            if ((await statFusePath(fs, inspectedPath, { followFinal: false })).type === "symlink") {
                throw new Error(`Transcript log path may not contain symbolic links: ${filePath}`);
            }
        }
        catch (error) {
            if (hasOwnErrorCode(error, "ENOENT")) {
                return;
            }
            throw error;
        }
    }
}
function resolveTranscriptFilePath(options, join) {
    if (options.logPath) {
        return options.logPath;
    }
    if (options.logDir && options.logFileName) {
        return join(options.logDir, options.logFileName);
    }
    throw new Error("createTranscriptWriter requires logPath or logDir + logFileName.");
}
