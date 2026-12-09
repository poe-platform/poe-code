import { rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { withLauncherFileSystem, writeManagedFile } from "../filesystem.js";
import { statFusePath, readFuseDirectory, removeFusePath, readFuseFile, mkdirFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ProcessState, StateStore } from "../types.js";
import { hasOwnErrorCode } from "../errors.js";
import { assertPathHasNoSymbolicLinks } from "../path-safety.js";
import { assertValidManagedProcessId } from "../process-id.js";
export const REMOVED_STATE_PREFIX = ".state-removed-";
function isNotFoundError(error: unknown): boolean {
    return hasOwnErrorCode(error, "ENOENT");
}

function resolveProcessDir(stateDir: string, id: string): string {
    assertValidManagedProcessId(id);
    return path.join(stateDir, id);
}
async function removeDirectory(fs: FuseFileSystem, directoryPath: string): Promise<void> {
    try {
        if ((await statFusePath(fs, directoryPath, { followFinal: false })).type === "symlink") {
            throw new Error(`Refusing to remove managed process through symbolic link: ${directoryPath}`);
        }
    }
    catch (error) {
        if (isNotFoundError(error)) {
            return;
        }
        throw error;
    }
    let entries: string[];
    try {
        entries = await (await readFuseDirectory(fs, directoryPath)).map(entry => new TextDecoder().decode(entry.name));
    }
    catch (error) {
        if (isNotFoundError(error)) {
            return;
        }
        throw error;
    }
    for (const entry of entries) {
        const entryPath = path.join(directoryPath, entry);
        const stat = await statFusePath(fs, entryPath);
        if (stat.type === "file") {
            await removeFusePath(fs, entryPath, { force: true });
            continue;
        }
        await removeDirectory(fs, entryPath);
    }
    await rmdirFusePath(fs, directoryPath);
}
async function assertRemovalTreeHasNoSymbolicLinks(fs: FuseFileSystem, targetPath: string): Promise<void> {
    try {
        if ((await statFusePath(fs, targetPath, { followFinal: false })).type === "symlink") {
            throw new Error(`Refusing to remove managed process through symbolic link: ${targetPath}`);
        }
    }
    catch (error) {
        if (isNotFoundError(error)) {
            return;
        }
        throw error;
    }
    if ((await statFusePath(fs, targetPath)).type === "file") {
        return;
    }
    for (const entry of await (await readFuseDirectory(fs, targetPath)).map(entry => new TextDecoder().decode(entry.name))) {
        await assertRemovalTreeHasNoSymbolicLinks(fs, path.join(targetPath, entry));
    }
}
export function createStateStore(stateDir: string, fs?: FuseFileSystem): StateStore {
    stateDir = path.resolve(stateDir);
    async function read(fs: FuseFileSystem, id: string): Promise<ProcessState | null> {
        const statePath = path.join(resolveProcessDir(stateDir, id), "state.json");
        try {
            await assertPathHasNoSymbolicLinks(fs, statePath);
            const content = await new TextDecoder().decode(await readFuseFile(fs, statePath));
            const parsed: unknown = JSON.parse(content);
            return assertValidProcessStateDocument(parsed, id);
        }
        catch (error) {
            if (isNotFoundError(error)) {
                return null;
            }
            throw error;
        }
    }
    async function write(fs: FuseFileSystem, id: string, state: ProcessState): Promise<void> {
 const processDir = resolveProcessDir(stateDir,id), statePath=path.join(processDir,"state.json");
 await assertPathHasNoSymbolicLinks(fs,statePath); await mkdirFusePath(fs,processDir,{recursive:true});
 await assertPathHasNoSymbolicLinks(fs,statePath); await writeManagedFile(fs,statePath,JSON.stringify(state,null,2)+"\n");
 }
    async function list(fs: FuseFileSystem): Promise<ProcessState[]> {
        let entries: string[];
        try {
            entries = await (await readFuseDirectory(fs, stateDir)).map(entry => new TextDecoder().decode(entry.name));
        }
        catch (error) {
            if (isNotFoundError(error)) {
                return [];
            }
            throw error;
        }
        const states: ProcessState[] = [];
        for (const entry of [...entries].sort()) {
            if (entry.startsWith(REMOVED_STATE_PREFIX)) {
                continue;
            }
            const entryPath = path.join(stateDir, entry);
            try {
                const stat = await statFusePath(fs, entryPath);
                if (stat.type === "file") {
                    continue;
                }
            }
            catch (error) {
                if (isNotFoundError(error)) {
                    continue;
                }
                throw error;
            }
            const state = await read(fs, entry);
            if (state !== null) {
                states.push(state);
            }
        }
        return states;
    }
    async function remove(fs: FuseFileSystem, id: string): Promise<void> {
        const processDir = resolveProcessDir(stateDir, id);
        const removedDir = path.join(stateDir, `${REMOVED_STATE_PREFIX}${id}-${randomUUID()}`);
        await assertPathHasNoSymbolicLinks(fs, processDir);
        await assertRemovalTreeHasNoSymbolicLinks(fs, processDir);
        try {
            await renameFusePath(fs, processDir, removedDir);
        }
        catch (error) {
            if (isNotFoundError(error)) {
                return;
            }
            throw error;
        }
        await removeDirectory(fs, removedDir).catch(() => undefined);
    }
    return {
 read: id => withLauncherFileSystem(fs, core => read(core,id)),
 write: (id,state) => withLauncherFileSystem(fs, core => write(core,id,state)),
 list: () => withLauncherFileSystem(fs, list),
 remove: id => withLauncherFileSystem(fs, core => remove(core,id))
 };
}
export function assertValidProcessStateDocument(value: unknown, id: string): ProcessState {
    if (!isProcessState(value, id)) {
        throw new Error(`Invalid process state document: ${id}`);
    }
    return value;
}
function isProcessState(value: unknown, id: string): value is ProcessState {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const state = value as Partial<ProcessState>;
    return (state.id === id &&
        (state.pid === null || typeof state.pid === "number") &&
        (state.status === "running" ||
            state.status === "stopped" ||
            state.status === "crashed" ||
            state.status === "restarting") &&
        (state.runtime === "host" || state.runtime === "docker") &&
        isPositiveSafeIntegerOrNull(state.pid) &&
        isNonNegativeSafeInteger(state.restartCount) &&
        (state.lastExitCode === null || isNonNegativeSafeInteger(state.lastExitCode)) &&
        (state.lastStartedAt === null || typeof state.lastStartedAt === "string") &&
        (state.lastStoppedAt === null || typeof state.lastStoppedAt === "string") &&
        typeof state.command === "string" &&
        Array.isArray(state.args) &&
        state.args.every((argument) => typeof argument === "string"));
}
function isPositiveSafeIntegerOrNull(value: unknown): value is number | null {
    return value === null || (typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value > 0);
}
function isNonNegativeSafeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
