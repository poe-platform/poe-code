import { withLauncherFileSystem } from "../filesystem.js";
import { statFusePath, removeFusePath, renameFusePath, readFuseDirectory, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import path from "node:path";
import { hasOwnErrorCode } from "../errors.js";
import type { LogWriter } from "../types.js";
import { assertPathHasNoSymbolicLinks } from "../path-safety.js";
function isNotFoundError(error: unknown): boolean {
    return hasOwnErrorCode(error, "ENOENT");
}
function getCurrentLogPath(logDir: string, stream: "stdout" | "stderr"): string {
    return path.join(logDir, `${stream}.log`);
}
function getRotatedLogPath(logDir: string, stream: "stdout" | "stderr", index: number): string {
    return path.join(logDir, `${stream}.${index}.log`);
}
async function isFile(fs: FuseFileSystem, filePath: string): Promise<boolean> {
    try {
        await assertPathHasNoSymbolicLinks(fs, filePath);
        return (await statFusePath(fs, filePath)).type === "file";
    }
    catch (error) {
        if (isNotFoundError(error)) {
            return false;
        }
        throw error;
    }
}
async function removeIfExists(fs: FuseFileSystem, filePath: string): Promise<void> {
    if (!(await isFile(fs, filePath))) {
        return;
    }
    await removeFusePath(fs, filePath, { force: true });
}
async function moveIfExists(fs: FuseFileSystem, sourcePath: string, destinationPath: string): Promise<void> {
    if (!(await isFile(fs, sourcePath))) {
        return;
    }
    await assertPathHasNoSymbolicLinks(fs, destinationPath);
    await renameFusePath(fs, sourcePath, destinationPath);
}
function getRotatedLogIndex(fileName: string, stream: "stdout" | "stderr"): number | null {
    const prefix = `${stream}.`;
    const suffix = ".log";
    if (!fileName.startsWith(prefix) || !fileName.endsWith(suffix)) {
        return null;
    }
    const rawIndex = fileName.slice(prefix.length, -suffix.length);
    const index = Number.parseInt(rawIndex, 10);
    if (!Number.isInteger(index) || index < 1 || `${index}` !== rawIndex) {
        return null;
    }
    return index;
}
async function removeAllStreamLogs(fs: FuseFileSystem, logDir: string, stream: "stdout" | "stderr"): Promise<void> {
    await removeIfExists(fs, getCurrentLogPath(logDir, stream));
    try {
        const fileNames = await (await readFuseDirectory(fs, logDir)).map(entry => new TextDecoder().decode(entry.name));
        for (const fileName of fileNames) {
            if (getRotatedLogIndex(fileName, stream) === null) {
                continue;
            }
            await removeFusePath(fs, path.join(logDir, fileName), { force: true });
        }
    }
    catch (error) {
        if (isNotFoundError(error)) {
            return;
        }
        throw error;
    }
}
function getLines(content: string): string[] {
    if (content.length === 0) {
        return [];
    }
    const lines = content.split("\n");
    if (content.endsWith("\n")) {
        lines.pop();
    }
    return lines;
}
export function createLogWriter(logDir: string, retainCount: number, fs?: FuseFileSystem): LogWriter {
    logDir = path.resolve(logDir);
    if (!Number.isFinite(retainCount) || !Number.isInteger(retainCount) || retainCount < 0) {
        throw new Error("retainCount must be a finite non-negative integer");
    }
    const maxRetainedRuns = retainCount;
    let operationQueue = Promise.resolve();
    function enqueue<T>(operation: () => Promise<T>): Promise<T> {
        const result = operationQueue.then(operation, operation);
        operationQueue = result.then(() => undefined, () => undefined);
        return result;
    }
    async function writeNow(fs: FuseFileSystem, line: string, stream: "stdout" | "stderr"): Promise<void> {
        await assertPathHasNoSymbolicLinks(fs, logDir);
        await mkdirFusePath(fs, logDir, { recursive: true });
        await assertPathHasNoSymbolicLinks(fs, logDir);
        const currentPath = getCurrentLogPath(logDir, stream);
        await assertPathHasNoSymbolicLinks(fs, currentPath);
        await writeFuseFile(fs, currentPath, new TextEncoder().encode(`${line}\n`), { flag: "a" });
    }
    function write(line: string, stream: "stdout" | "stderr"): Promise<void> {
        return enqueue(() => withLauncherFileSystem(fs, core => writeNow(core, line, stream)));
    }
    async function rotateStream(fs: FuseFileSystem, stream: "stdout" | "stderr"): Promise<void> {
        const currentPath = getCurrentLogPath(logDir, stream);
        if (maxRetainedRuns === 0) {
            await removeAllStreamLogs(fs, logDir, stream);
            return;
        }
        await removeIfExists(fs, getRotatedLogPath(logDir, stream, maxRetainedRuns));
        for (let index = maxRetainedRuns - 1; index >= 1; index -= 1) {
            await moveIfExists(fs, getRotatedLogPath(logDir, stream, index), getRotatedLogPath(logDir, stream, index + 1));
        }
        await moveIfExists(fs, currentPath, getRotatedLogPath(logDir, stream, 1));
    }
    async function rotateNow(fs: FuseFileSystem): Promise<void> {
        await assertPathHasNoSymbolicLinks(fs, logDir);
        const priorLogs = await captureLogs(fs, logDir);
        try {
            await rotateStream(fs, "stdout");
            await rotateStream(fs, "stderr");
        }
        catch (error) {
            await restoreLogs(fs, logDir, priorLogs);
            throw error;
        }
    }
    function rotate(): Promise<void> {
        return enqueue(() => withLauncherFileSystem(fs, rotateNow));
    }
    async function tailNow(fs: FuseFileSystem, stream: "stdout" | "stderr", lines = 50): Promise<string[]> {
        if (!Number.isFinite(lines) || !Number.isInteger(lines) || lines < 0) {
            throw new Error("lines must be a finite non-negative integer");
        }
        try {
            await assertPathHasNoSymbolicLinks(fs, logDir);
            const currentPath = getCurrentLogPath(logDir, stream);
            await assertPathHasNoSymbolicLinks(fs, currentPath);
            const content = await new TextDecoder().decode(await readFuseFile(fs, currentPath));
            const allLines = getLines(content);
            if (lines === 0) {
                return [];
            }
            return allLines.slice(-lines);
        }
        catch (error) {
            if (isNotFoundError(error)) {
                return [];
            }
            throw error;
        }
    }
    function tail(stream: "stdout" | "stderr", lines = 50): Promise<string[]> {
        return enqueue(() => withLauncherFileSystem(fs, core => tailNow(core, stream, lines)));
    }
    function close(): void { }
    return { write, rotate, tail, close };
}
async function captureLogs(fs: FuseFileSystem, logDir: string): Promise<Map<string, string>> {
    const snapshot = new Map<string, string>();
    let fileNames: string[];
    try {
        fileNames = await (await readFuseDirectory(fs, logDir)).map(entry => new TextDecoder().decode(entry.name));
    }
    catch (error) {
        if (isNotFoundError(error)) {
            return snapshot;
        }
        throw error;
    }
    for (const fileName of fileNames) {
        if (fileName !== "stdout.log" &&
            fileName !== "stderr.log" &&
            getRotatedLogIndex(fileName, "stdout") === null &&
            getRotatedLogIndex(fileName, "stderr") === null) {
            continue;
        }
        const filePath = path.join(logDir, fileName);
        await assertPathHasNoSymbolicLinks(fs, filePath);
        snapshot.set(filePath, await new TextDecoder().decode(await readFuseFile(fs, filePath)));
    }
    return snapshot;
}
async function restoreLogs(fs: FuseFileSystem, logDir: string, snapshot: Map<string, string>): Promise<void> {
    let fileNames: string[] = [];
    try {
        fileNames = await (await readFuseDirectory(fs, logDir)).map(entry => new TextDecoder().decode(entry.name));
    }
    catch (error) {
        if (!isNotFoundError(error)) {
            throw error;
        }
    }
    for (const fileName of fileNames) {
        const filePath = path.join(logDir, fileName);
        const managed = fileName === "stdout.log" ||
            fileName === "stderr.log" ||
            getRotatedLogIndex(fileName, "stdout") !== null ||
            getRotatedLogIndex(fileName, "stderr") !== null;
        if (managed && !snapshot.has(filePath)) {
            await assertPathHasNoSymbolicLinks(fs, filePath);
            await removeFusePath(fs, filePath, { force: true });
        }
    }
    for (const [filePath, content] of snapshot) {
        await assertPathHasNoSymbolicLinks(fs, filePath);
        await writeFuseFile(fs, filePath, new TextEncoder().encode(content));
    }
}
