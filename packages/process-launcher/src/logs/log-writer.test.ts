import { symlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { onTestFinished } from "vitest";
import { readFuseFile, mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";

import path from "node:path";
import { createLogWriter } from "./log-writer.js";
import { createLogWriter as createLogWriterFromIndex } from "../index.js";
async function withObjectPrototypeProperties<T>(properties: Record<string, unknown>, callback: () => Promise<T> | T): Promise<T> {
    const originals = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(properties)) {
        originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
        Object.defineProperty(Object.prototype, key, {
            configurable: true,
            value,
            writable: true
        });
    }
    try {
        return await callback();
    }
    finally {
        for (const [key, descriptor] of originals) {
            if (descriptor === undefined) {
                delete (Object.prototype as Record<string, unknown>)[key];
            }
            else {
                Object.defineProperty(Object.prototype, key, descriptor);
            }
        }
    }
}
function createMemFs(): FuseFileSystem { const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); return fs; }
async function symlink(fs: FuseFileSystem, target: string, path: string): Promise<void> { await symlinkFusePath(fs, target, path); }
describe("createLogWriter", () => {
    it("is exported from the package entrypoint", () => {
        expect(createLogWriterFromIndex).toBe(createLogWriter);
    });
    it("write() creates log file and appends line", async () => {
        const fs = createMemFs();
        const writer = createLogWriter("/logs", 3, fs);
        await writer.write("hello", "stdout");
        await expect(readFuseFile(fs, "/logs/stdout.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("hello\n");
    });
    it("write() appends multiple lines", async () => {
        const fs = createMemFs();
        const writer = createLogWriter("/logs", 3, fs);
        await writer.write("first", "stdout");
        await writer.write("second", "stdout");
        await expect(readFuseFile(fs, "/logs/stdout.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("first\nsecond\n");
    });
    it("write() handles stdout and stderr separately", async () => {
        const fs = createMemFs();
        const writer = createLogWriter("/logs", 3, fs);
        await writer.write("out", "stdout");
        await writer.write("err", "stderr");
        await expect(readFuseFile(fs, "/logs/stdout.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("out\n");
        await expect(readFuseFile(fs, "/logs/stderr.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("err\n");
    });
    it("rejects logging through a symlinked log directory", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/project/logs", { recursive: true });
        await mkdirFusePath(fs, "/outside", { recursive: true });
        await symlink(fs, "/outside", "/project/logs/linked");
        const writer = createLogWriter("/project/logs/linked", 1, fs);
        await expect(writer.write("external write", "stdout")).rejects.toThrow("symbolic link");
        await expect(readFuseFile(fs, "/outside/stdout.log").then(bytes => new TextDecoder().decode(bytes))).rejects.toThrow();
    });
    it("rejects writing through a symlinked current log file", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/logs", { recursive: true });
        await mkdirFusePath(fs, "/outside", { recursive: true });
        await writeFuseFile(fs, "/outside/stdout.log", new TextEncoder().encode("external\n"));
        await symlink(fs, "/outside/stdout.log", "/logs/stdout.log");
        const writer = createLogWriter("/logs", 1, fs);
        await expect(writer.write("external write", "stdout")).rejects.toThrow("symbolic link");
        await expect(readFuseFile(fs, "/outside/stdout.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("external\n");
    });
    it("rejects tailing through a symlinked current log file", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/logs", { recursive: true });
        await mkdirFusePath(fs, "/outside", { recursive: true });
        await writeFuseFile(fs, "/outside/stdout.log", new TextEncoder().encode("external\n"));
        await symlink(fs, "/outside/stdout.log", "/logs/stdout.log");
        const writer = createLogWriter("/logs", 1, fs);
        await expect(writer.tail("stdout")).rejects.toThrow("symbolic link");
    });
    it("rotate() shifts log files from current to .1", async () => {
        const fs = createMemFs();
        const writer = createLogWriter("/logs", 3, fs);
        await writer.write("hello", "stdout");
        await writer.rotate();
        await expect(readFuseFile(fs, "/logs/stdout.1.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("hello\n");
        await expect(readFuseFile(fs, "/logs/stdout.log").then(bytes => new TextDecoder().decode(bytes))).rejects.toThrow();
    });
    it("rotate() shifts numbered files", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/logs", { recursive: true });
        await writeFuseFile(fs, "/logs/stdout.log", new TextEncoder().encode("current\n"));
        await writeFuseFile(fs, "/logs/stdout.1.log", new TextEncoder().encode("previous\n"));
        const writer = createLogWriter("/logs", 3, fs);
        await writer.rotate();
        await expect(readFuseFile(fs, "/logs/stdout.1.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("current\n");
        await expect(readFuseFile(fs, "/logs/stdout.2.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("previous\n");
    });
    it("rejects rotating through a symlinked current log file", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/logs", { recursive: true });
        await mkdirFusePath(fs, "/outside", { recursive: true });
        await writeFuseFile(fs, "/outside/stdout.log", new TextEncoder().encode("external\n"));
        await symlink(fs, "/outside/stdout.log", "/logs/stdout.log");
        const writer = createLogWriter("/logs", 1, fs);
        await expect(writer.rotate()).rejects.toThrow("symbolic link");
        await expect(readFuseFile(fs, "/outside/stdout.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("external\n");
    });
    it("rejects rotating into a symlinked retained log file", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/logs", { recursive: true });
        await mkdirFusePath(fs, "/outside", { recursive: true });
        await writeFuseFile(fs, "/logs/stdout.log", new TextEncoder().encode("current\n"));
        await writeFuseFile(fs, "/outside/stdout.1.log", new TextEncoder().encode("external\n"));
        await symlink(fs, "/outside/stdout.1.log", "/logs/stdout.1.log");
        const writer = createLogWriter("/logs", 1, fs);
        await expect(writer.rotate()).rejects.toThrow("symbolic link");
        await expect(readFuseFile(fs, "/logs/stdout.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("current\n");
        await expect(readFuseFile(fs, "/outside/stdout.1.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("external\n");
    });
    it("serializes writes with rotation so concurrent appended lines are retained", async () => {
        const baseFs = createMemFs();
        let releaseRotation!: () => void;
        let copiedCurrent!: () => void;
        const copied = new Promise<void>((resolve) => {
            copiedCurrent = resolve;
        });
        const gate = new Promise<void>((resolve) => {
            releaseRotation = resolve;
        });
        const fs: FuseFileSystem = {
            ...baseFs,
            async rename(parent,name,destination,newName,options) {
 const destinationPath='/logs/'+new TextDecoder().decode(newName);
                await baseFs.rename!(parent,name,destination,newName,options);
                if (destinationPath === "/logs/stdout.1.log") {
                    copiedCurrent();
                    await gate;
                }
            },

        };
        const writer = createLogWriter("/logs", 3, fs);
        await writer.write("old", "stdout");
        const rotating = writer.rotate();
        await copied;
        const writing = writer.write("late", "stdout");
        const outcomeBeforeRotationCompletes = await Promise.race([
            writing.then(() => "written"),
            new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 10))
        ]);
        expect(outcomeBeforeRotationCompletes).toBe("pending");
        releaseRotation();
        await Promise.all([rotating, writing]);
        await expect(readFuseFile(fs, "/logs/stdout.1.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("old\n");
        await expect(writer.tail("stdout")).resolves.toEqual(["late"]);
    });
    it("preserves prior retained logs if rotating the current log fails", async () => {
        const baseFs = createMemFs();
        await mkdirFusePath(baseFs, "/logs", { recursive: true });
        await writeFuseFile(baseFs, "/logs/stdout.log", new TextEncoder().encode("current\n"));
        await writeFuseFile(baseFs, "/logs/stdout.1.log", new TextEncoder().encode("retained\n"));
        const fs: FuseFileSystem = {
            ...baseFs,
            async rename(parent,name,destination,newName,options) {
 const sourcePath='/logs/'+new TextDecoder().decode(name),destinationPath='/logs/'+new TextDecoder().decode(newName);
                if (sourcePath === "/logs/stdout.log" && destinationPath === "/logs/stdout.1.log") {
                    throw new Error("injected rotation failure");
                }
                await baseFs.rename!(parent,name,destination,newName,options);
            }
        };
        await expect(createLogWriter("/logs", 1, fs).rotate()).rejects.toThrow("injected rotation failure");
        await expect(readFuseFile(baseFs, "/logs/stdout.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("current\n");
        await expect(readFuseFile(baseFs, "/logs/stdout.1.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("retained\n");
    });
    it("preserves both streams when zero-retention cleanup cannot finish", async () => {
        const baseFs = createMemFs();
        await mkdirFusePath(baseFs, "/logs", { recursive: true });
        await writeFuseFile(baseFs, "/logs/stdout.log", new TextEncoder().encode("stdout current\n"));
        await writeFuseFile(baseFs, "/logs/stderr.log", new TextEncoder().encode("stderr current\n"));
        const fs: FuseFileSystem = {
            ...baseFs,
            async unlink(parent,name,options) {
 const filePath='/logs/'+new TextDecoder().decode(name);
                if (filePath === "/logs/stderr.log") {
                    throw new Error("injected stderr removal failure");
                }
                return baseFs.unlink!(parent,name,options);
            }
        };
        await expect(createLogWriter("/logs", 0, fs).rotate()).rejects.toThrow("injected stderr removal failure");
        await expect(readFuseFile(baseFs, "/logs/stdout.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("stdout current\n");
        await expect(readFuseFile(baseFs, "/logs/stderr.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("stderr current\n");
    });
    it("rotate() deletes oldest file beyond retainCount", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/logs", { recursive: true });
        await writeFuseFile(fs, "/logs/stdout.log", new TextEncoder().encode("current\n"));
        await writeFuseFile(fs, "/logs/stdout.1.log", new TextEncoder().encode("previous\n"));
        await writeFuseFile(fs, "/logs/stdout.2.log", new TextEncoder().encode("oldest\n"));
        const writer = createLogWriter("/logs", 2, fs);
        await writer.rotate();
        await expect(readFuseFile(fs, "/logs/stdout.1.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("current\n");
        await expect(readFuseFile(fs, "/logs/stdout.2.log").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("previous\n");
        await expect(readFuseFile(fs, "/logs/stdout.3.log").then(bytes => new TextDecoder().decode(bytes))).rejects.toThrow();
    });
    it("rotate() removes all retained history when retainCount is zero", async () => {
        const fs = createMemFs();
        await mkdirFusePath(fs, "/logs", { recursive: true });
        await writeFuseFile(fs, "/logs/stdout.log", new TextEncoder().encode("current\n"));
        await writeFuseFile(fs, "/logs/stdout.1.log", new TextEncoder().encode("previous\n"));
        const writer = createLogWriter("/logs", 0, fs);
        await writer.rotate();
        await expect(readFuseFile(fs, "/logs/stdout.log").then(bytes => new TextDecoder().decode(bytes))).rejects.toThrow();
        await expect(readFuseFile(fs, "/logs/stdout.1.log").then(bytes => new TextDecoder().decode(bytes))).rejects.toThrow();
    });
    it("rejects a non-finite retention count", () => {
        expect(() => createLogWriter("/logs", Number.POSITIVE_INFINITY, createMemFs())).toThrow("retainCount must be a finite non-negative integer");
    });
    it("rotate() is safe when no log files exist", async () => {
        const writer = createLogWriter("/logs", 3, createMemFs());
        await expect(writer.rotate()).resolves.toBeUndefined();
    });
    it("tail() returns last N lines", async () => {
        const fs = createMemFs();
        const writer = createLogWriter("/logs", 3, fs);
        await writer.write("one", "stdout");
        await writer.write("two", "stdout");
        await writer.write("three", "stdout");
        await expect(writer.tail("stdout", 2)).resolves.toEqual(["two", "three"]);
    });
    it("tail() returns empty array for non-existent file", async () => {
        const writer = createLogWriter("/logs", 3, createMemFs());
        await expect(writer.tail("stdout", 10)).resolves.toEqual([]);
    });
    it("does not hide tail read errors with inherited missing codes", async () => {
        const baseFs = createMemFs();
        await mkdirFusePath(baseFs,"/logs"); await writeFuseFile(baseFs,"/logs/stdout.log",new Uint8Array([1]));
        const fs = {
            ...baseFs,
            read: async () => { throw new Error("log read denied");
            }
        } as FuseFileSystem;
        const writer = createLogWriter("/logs", 3, fs);
        await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
            await expect(writer.tail("stdout", 10)).rejects.toThrow("log read denied");
        });
    });
    it("tail() defaults to 50 lines", async () => {
        const fs = createMemFs();
        const writer = createLogWriter("/logs", 3, fs);
        for (let index = 1; index <= 60; index += 1) {
            await writer.write(`line-${index}`, "stdout");
        }
        await expect(writer.tail("stdout")).resolves.toEqual(Array.from({ length: 50 }, (_, offset) => `line-${offset + 11}`));
    });
    it("tail() returns no lines when asked for zero", async () => {
        const fs = createMemFs();
        const writer = createLogWriter("/logs", 3, fs);
        await writer.write("one", "stdout");
        await writer.write("two", "stdout");
        await expect(writer.tail("stdout", 0)).resolves.toEqual([]);
    });
    it("rejects a non-finite tail line limit", async () => {
        const fs = createMemFs();
        const writer = createLogWriter("/logs", 3, fs);
        await writer.write("one", "stdout");
        await expect(writer.tail("stdout", Number.NaN)).rejects.toThrow("lines must be a finite non-negative integer");
    });
    it("full lifecycle keeps tail() scoped to the current run", async () => {
        const fs = createMemFs();
        const writer = createLogWriter("/logs", 3, fs);
        await writer.write("old-1", "stdout");
        await writer.write("old-2", "stdout");
        await writer.rotate();
        await writer.write("new-1", "stdout");
        await writer.write("new-2", "stdout");
        await expect(writer.tail("stdout")).resolves.toEqual(["new-1", "new-2"]);
        await expect(readFuseFile(fs, path.join("/logs", "stdout.1.log")).then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("old-1\nold-2\n");
    });
});
