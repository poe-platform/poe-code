import { readText } from "../../test/native-files.js";
import { createMemoryFuseFileSystem, mkdirFusePath, symlinkFusePath, readFuseDirectory, statFusePath, type FuseFileSystem } from "@poe-platform/safe-fs/core";
import { constants as nodeFsConstants } from "node:fs";
import * as nodeFsPromises from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { getSystemErrorName } from "node:util";
import { Volume } from "memfs";
import { describe, expect, it, vi } from "vitest";
import { Budget } from "../interp/budget.js";
import { digestHostCallArguments } from "../interp/host-call.js";
import { readHostOperationPolicy } from "../interp/host-bridge.js";
import { run } from "../run.js";
import { encode, STRING_ENCODINGS, createFuseFixture } from "./fs.conformance.fixture.js";
import { makeFsModule } from "./fs.js";
vi.mock("#safe-js-platform", async (importOriginal) => {
    const platform = await importOriginal<typeof import("#safe-js-platform")>();
    return { ...platform, get hostPlatform() { return process.platform; } };
});
const SAMPLE_TEXT = "héllo ✓";
const NUL_BYTE = "\u0000";
const STAT_NUMBER_FIELDS = [
    "dev",
    "mode",
    "nlink",
    "uid",
    "gid",
    "rdev",
    "blksize",
    "ino",
    "size",
    "blocks",
    "atimeMs",
    "mtimeMs",
    "ctimeMs",
    "birthtimeMs"
] as const;
const FILE_TYPE_PREDICATES = [
    "isFile",
    "isDirectory",
    "isSymbolicLink",
    "isBlockDevice",
    "isCharacterDevice",
    "isFIFO",
    "isSocket"
] as const;
const BUFFER_MESSAGE = (operation: string): string => `fs.${operation} cannot return a Buffer inside SafeJS; pass a string encoding such as "utf8".`;
const BIGINT_MESSAGE = (operation: string): string => `fs.${operation} cannot return BigInt fields inside SafeJS; omit bigint and read the *Ms timestamps instead.`;
const UNSUPPORTED_PATH_MESSAGE = (operation: string, form: string, argument: string): string => `fs.${operation} cannot accept ${form} as the '${argument}' argument inside SafeJS; pass the path as a string.`;
const FILTER_MESSAGE = "fs.cp cannot honour the 'filter' option inside SafeJS; a closure is dropped from the digest that identifies a host call across a snapshot, so a resumed run could reconcile against a copy that took a different set of files, and under a root it would read the rewritten host paths rather than the ones the script wrote — walk the tree with readdir and copy the entries you want instead.";
const DEREFERENCE_MESSAGE = "fs.cp cannot honour the 'dereference' option inside SafeJS; a root canonicalizes cp's src and dest but never the paths nested inside the tree, so node would copy an escaping link's target inside root where the script could read it — copy without dereference and a nested link stays a link the root still refuses to read through.";
function untyped(fs: ReturnType<typeof makeFsModule>): Record<string, (...args: readonly unknown[]) => Promise<unknown>> {
    return fs as unknown as Record<string, (...args: readonly unknown[]) => Promise<unknown>>;
}
async function readCode(operation: Promise<unknown>): Promise<unknown> {
    try {
        await operation;
    }
    catch (error) {
        return (error as {
            code?: unknown;
        }).code;
    }
    throw new Error("Expected the operation to reject.");
}
async function readDenial(operation: Promise<unknown>): Promise<Record<string, unknown>> {
    try {
        await operation;
    }
    catch (error) {
        const denial = error as NodeJS.ErrnoException & {
            dest?: string;
        };
        return {
            code: denial.code,
            errno: getSystemErrorName(denial.errno as number),
            syscall: denial.syscall,
            path: denial.path,
            ...(Object.hasOwn(denial, "dest") ? { dest: denial.dest } : {})
        };
    }
    throw new Error("Expected the operation to reject.");
}
async function readRejection(operation: Promise<unknown>): Promise<{
    name: string;
    message: string;
}> {
    try {
        await operation;
    }
    catch (error) {
        const { name, message } = error as Error;
        return { name, message };
    }
    throw new Error("Expected the operation to reject.");
}
describe("makeFsModule", () => {
    it("reads a file through the injected implementation", async () => {
        const { fs } = await createFs({ "/repo/file.txt": "contents" });
        expect(await fs.readFile("/repo/file.txt", "utf8")).toBe("contents");
    });
    it("writes, appends, and truncates a file", async () => {
        const { fs, volume } = await createFs({ "/repo/keep.txt": "" });
        await fs.writeFile("/repo/file.txt", "one");
        await fs.appendFile("/repo/file.txt", "-two");
        expect(await readText(volume, "/repo/file.txt")).toBe("one-two");
        await fs.truncate("/repo/file.txt", 3);
        expect(await readText(volume, "/repo/file.txt")).toBe("one");
    });
    it("creates directories and returns the implementation's result untouched", async () => {
        const { fs, volume } = await createFs({ "/repo/keep.txt": "" });

        expect(await fs.mkdir("/repo/one/two", { recursive: true })).toBe("/repo/one");
        expect(await fs.mkdir("/repo/one", { recursive: true })).toBe(undefined);
        expect(await exists(volume, "/repo/one/two")).toBe(true);
    });
    it("removes files and directories", async () => {
        const { fs, volume } = await createFs({
            "/repo/file.txt": "contents",
            "/repo/tree/nested/file.txt": "contents",
            "/repo/empty/keep.txt": ""
        });
        await fs.rm("/repo/file.txt");
        await fs.rm("/repo/tree", { recursive: true });
        await fs.rm("/repo/empty/keep.txt");
        await fs.rmdir("/repo/empty");
        expect(await exists(volume, "/repo/file.txt")).toBe(false);
        expect(await exists(volume, "/repo/tree")).toBe(false);
        expect(await exists(volume, "/repo/empty")).toBe(false);
    });
    it("lists directory entries", async () => {
        const { fs } = await createFs({ "/repo/a.txt": "a", "/repo/b.txt": "b" });
        expect(new Set(await fs.readdir("/repo"))).toEqual(new Set(["a.txt", "b.txt"]));
    });
    it("stats a file and lstats a symlink", async () => {
        const { fs } = await createFs({ "/repo/file.txt": "contents" });
        await fs.symlink("/repo/file.txt", "/repo/link.txt");
        const stats = await fs.stat("/repo/file.txt");
        expect(stats.isFile()).toBe(true);
        expect(stats.size).toBe("contents".length);
        expect((await fs.stat("/repo/link.txt")).isSymbolicLink()).toBe(false);
        expect((await fs.lstat("/repo/link.txt")).isSymbolicLink()).toBe(true);
    });
    it("checks access with node's constants", async () => {
        const { fs } = await createFs({ "/repo/file.txt": "contents" });
        await expect(fs.access("/repo/file.txt", fs.constants.R_OK)).resolves.toBeUndefined();
    });
    it("copies and renames files", async () => {
        const { fs, volume } = await createFs({ "/repo/file.txt": "contents" });
        await fs.copyFile("/repo/file.txt", "/repo/copy.txt");
        await fs.rename("/repo/copy.txt", "/repo/renamed.txt");
        expect(await readText(volume, "/repo/renamed.txt")).toBe("contents");
        expect(await exists(volume, "/repo/copy.txt")).toBe(false);
    });
    it("resolves a real path through a symlink", async () => {
        const { fs } = await createFs({ "/repo/file.txt": "contents" });
        await fs.symlink("/repo/file.txt", "/repo/link.txt");
        expect(await fs.realpath("/repo/link.txt")).toBe("/repo/file.txt");
    });
    it("creates a temporary directory from a prefix", async () => {
        const { fs, volume } = await createFs({ "/repo/keep.txt": "" });
        const created = await fs.mkdtemp("/repo/tmp-");
        expect(created.startsWith("/repo/tmp-")).toBe(true);
        expect(created.length).toBeGreaterThan("/repo/tmp-".length);
        expect((await statFusePath(volume, created)).type === "directory").toBe(true);
    });
    it("reads back a symlink target exactly as stored", async () => {
        const { fs } = await createFs({ "/repo/file.txt": "contents" });
        await fs.symlink("./file.txt", "/repo/link.txt");
        expect(await fs.readlink("/repo/link.txt")).toBe("./file.txt");
    });
    it("hard links a file", async () => {
        const { fs, volume } = await createFs({ "/repo/file.txt": "contents" });
        await fs.link("/repo/file.txt", "/repo/hard.txt");
        expect(await readText(volume, "/repo/hard.txt")).toBe("contents");
    });
    it("updates the mode", async () => {
        const { fs } = await createFs({ "/repo/file.txt": "contents" });
        await fs.chmod("/repo/file.txt", 0o600);
        expect((await fs.stat("/repo/file.txt")).mode & 0o777).toBe(0o600);
    });
    it("updates the times", async () => {
        const { fs } = await createFs({ "/repo/file.txt": "contents" });
        await fs.utimes("/repo/file.txt", 1000, 2000);
        const stats = await fs.stat("/repo/file.txt");
        expect(stats.atimeMs).toBe(1000000);
        expect(stats.mtimeMs).toBe(2000000);
    });
    it("exposes node's fs constants", async () => {
        const { fs } = await createFs();
        expect(fs.constants).toEqual({
            F_OK: nodeFsConstants.F_OK,
            R_OK: nodeFsConstants.R_OK,
            W_OK: nodeFsConstants.W_OK,
            X_OK: nodeFsConstants.X_OK,
            COPYFILE_EXCL: nodeFsConstants.COPYFILE_EXCL
        });
    });
    it("does not export capabilities that cannot cross the sandbox", async () => {
        const { fs } = await createFs();
        for (const name of ["open", "opendir", "watch", "glob", "createReadStream", "readFileSync"]) {
            expect(Object.hasOwn(fs, name)).toBe(false);
        }
    });
    describe("errno for a missing file", () => {
        const cases: Record<string, (fs: ReturnType<typeof makeFsModule>) => Promise<unknown>> = {
            readFile: (fs) => fs.readFile("/repo/missing.txt", "utf8"),
            writeFile: (fs) => fs.writeFile("/repo/missing/file.txt", "contents"),
            appendFile: (fs) => fs.appendFile("/repo/missing/file.txt", "contents"),
            mkdir: (fs) => fs.mkdir("/repo/missing/nested"),
            rm: (fs) => fs.rm("/repo/missing.txt"),
            rmdir: (fs) => fs.rmdir("/repo/missing"),
            readdir: (fs) => fs.readdir("/repo/missing"),
            stat: (fs) => fs.stat("/repo/missing.txt"),
            lstat: (fs) => fs.lstat("/repo/missing.txt"),
            access: (fs) => fs.access("/repo/missing.txt"),
            copyFile: (fs) => fs.copyFile("/repo/missing.txt", "/repo/copy.txt"),
            rename: (fs) => fs.rename("/repo/missing.txt", "/repo/renamed.txt"),
            realpath: (fs) => fs.realpath("/repo/missing.txt"),
            mkdtemp: (fs) => fs.mkdtemp("/repo/missing/tmp-"),
            truncate: (fs) => fs.truncate("/repo/missing.txt", 0),
            symlink: (fs) => fs.symlink("/repo/file.txt", "/repo/missing/link.txt"),
            readlink: (fs) => fs.readlink("/repo/missing.txt"),
            link: (fs) => fs.link("/repo/missing.txt", "/repo/hard.txt"),
            utimes: (fs) => fs.utimes("/repo/missing.txt", 0, 0),
            chmod: (fs) => fs.chmod("/repo/missing.txt", 0o600)
        };
        for (const [name, invoke] of Object.entries(cases)) {
            it(`${name} rejects with ENOENT`, async () => {
                const { fs } = await createFs({ "/repo/file.txt": "contents" });
                expect(await readCode(invoke(fs))).toBe("ENOENT");
            });
        }
    });
    describe("string encodings", () => {
        for (const encoding of STRING_ENCODINGS) {
            it(`readFile returns node's ${encoding} string for both option forms`, async () => {
                const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
                const expected = encode(SAMPLE_TEXT, encoding);
                expect(await fs.readFile("/repo/file.txt", encoding)).toBe(expected);
                expect(await fs.readFile("/repo/file.txt", { encoding })).toBe(expected);
            });
        }
        it("readlink and realpath return node's string for every encoding", async () => {
            const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
            await fs.symlink("./file.txt", "/repo/link.txt");
            for (const encoding of STRING_ENCODINGS) {
                expect(await fs.readlink("/repo/link.txt", encoding), encoding).toBe(encode("./file.txt", encoding));
                expect(await fs.readlink("/repo/link.txt", { encoding }), encoding).toBe(encode("./file.txt", encoding));
                expect(await fs.realpath("/repo/link.txt", encoding), encoding).toBe(encode("/repo/file.txt", encoding));
            }
        });
        it("readlink, realpath, and readdir default to node's utf8 strings", async () => {
            const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
            await fs.symlink("./file.txt", "/repo/link.txt");
            expect(await fs.readlink("/repo/link.txt")).toBe("./file.txt");
            expect(await fs.realpath("/repo/link.txt")).toBe("/repo/file.txt");
            expect(new Set(await fs.readdir("/repo"))).toEqual(new Set(["file.txt", "link.txt"]));
            expect(await untyped(fs).readlink("/repo/link.txt", null)).toBe("./file.txt");
            expect(await untyped(fs).realpath("/repo/file.txt", null)).toBe("/repo/file.txt");
            expect(new Set((await untyped(fs).readdir("/repo", null)) as string[])).toEqual(new Set(["file.txt", "link.txt"]));
        });
        it("writeFile and appendFile accept a string with node's encoding options", async () => {
            const { fs, volume } = await createFs({ "/repo/keep.txt": "" });
            await fs.writeFile("/repo/file.txt", encode("hello", "hex"), "hex");
            await fs.appendFile("/repo/file.txt", encode(" world", "hex"), { encoding: "hex" });
            expect(await readText(volume, "/repo/file.txt")).toBe("hello world");
        });
    });
    describe("unsupported capabilities", () => {
        const bufferReadFileCases: Record<string, (fs: ReturnType<typeof untyped>) => Promise<unknown>> = {
            "no options": (fs) => fs.readFile("/repo/file.txt"),
            "null options": (fs) => fs.readFile("/repo/file.txt", null),
            "empty options": (fs) => fs.readFile("/repo/file.txt", {}),
            "array options": (fs) => fs.readFile("/repo/file.txt", []),
            "function options": (fs) => fs.readFile("/repo/file.txt", () => { }),
            "a null encoding": (fs) => fs.readFile("/repo/file.txt", { encoding: null }),
            "an undefined encoding": (fs) => fs.readFile("/repo/file.txt", { encoding: undefined }),
            'the "buffer" encoding': (fs) => fs.readFile("/repo/file.txt", "buffer"),
            'an { encoding: "buffer" } option': (fs) => fs.readFile("/repo/file.txt", { encoding: "buffer" })
        };
        for (const [name, invoke] of Object.entries(bufferReadFileCases)) {
            it(`readFile with ${name} rejects with a TypeError naming Buffer`, async () => {
                const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
                expect(await readRejection(invoke(untyped(fs)))).toEqual({
                    name: "TypeError",
                    message: BUFFER_MESSAGE("readFile")
                });
            });
        }
        const bufferEncodingTargets = {
            readlink: "/repo/link.txt",
            realpath: "/repo/file.txt",
            readdir: "/repo",
            mkdtemp: "/repo/tmp-"
        } as const;
        for (const [operation, path] of Object.entries(bufferEncodingTargets)) {
            it(`${operation} with a buffer encoding rejects with a TypeError naming Buffer`, async () => {
                const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
                await fs.symlink("./file.txt", "/repo/link.txt");
                expect(await readRejection(untyped(fs)[operation](path, "buffer"))).toEqual({
                    name: "TypeError",
                    message: BUFFER_MESSAGE(operation)
                });
                expect(await readRejection(untyped(fs)[operation](path, { encoding: "buffer" }))).toEqual({
                    name: "TypeError",
                    message: BUFFER_MESSAGE(operation)
                });
            });
        }
        for (const operation of ["stat", "lstat"] as const) {
            it(`${operation} with bigint: true rejects with a TypeError naming BigInt`, async () => {
                const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
                expect(await readRejection(untyped(fs)[operation]("/repo/file.txt", { bigint: true }))).toEqual({
                    name: "TypeError",
                    message: BIGINT_MESSAGE(operation)
                });
            });
        }
        it("writes nothing when a call rejects as unsupported", async () => {
            const files = { "/repo/file.txt": SAMPLE_TEXT, "/repo/sub/nested.txt": "nested" };
            const { fs, volume } = await createFs(files);
            const before = await snapshotVolume(volume);
            await readRejection(untyped(fs).readFile("/repo/file.txt"));
            await readRejection(untyped(fs).readFile("/repo/file.txt", { encoding: "buffer" }));
            await readRejection(untyped(fs).readdir("/repo", "buffer"));
            await readRejection(untyped(fs).realpath("/repo/file.txt", "buffer"));
            await readRejection(untyped(fs).mkdtemp("/repo/tmp-", "buffer"));
            await readRejection(untyped(fs).stat("/repo/file.txt", { bigint: true }));
            await readRejection(untyped(fs).lstat("/repo/file.txt", { bigint: true }));
            expect(await snapshotVolume(volume)).toEqual(before);
        });
        it("treats bigint: false as a numeric stat", async () => {
            const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
            expect(typeof (await fs.stat("/repo/file.txt", { bigint: false })).size).toBe("number");
        });
    });
    describe("option surface", () => {
        const SIGNAL_MESSAGE = (operation: string): string => `fs.${operation} cannot honour the 'signal' option inside SafeJS; the sandbox has no AbortController, and cancelling a run is the host's to request rather than the script's.`;
        const UNKNOWN_MESSAGE = (operation: string, option: string): string => `fs.${operation} cannot honour the '${option}' option inside SafeJS; node declares no such option for it, and an unrecognised option is refused rather than silently ignored.`;
        const THROW_IF_NO_ENTRY_MESSAGE = (operation: string): string => `fs.${operation} cannot honour the 'throwIfNoEntry' option inside SafeJS; support differs across host runtimes and filesystem implementations, so catch the ENOENT rejection instead.`;
        it("creates parent directories and applies the mode mkdir was given", async () => {
            const { fs, volume } = await createOptionFs();
            await fs.mkdir("/repo/made/deep", { recursive: true, mode: 0o700 });
            expect((await statFusePath(volume, "/repo/made/deep")).type === "directory").toBe(true);
            expect((await statFusePath(volume, "/repo/made/deep")).mode! & 0o777).toBe(0o700);
        });
        it("removes a tree with rm recursive and forgives a missing path with force", async () => {
            const { fs, volume } = await createOptionFs();
            await fs.rm("/repo/tree", { recursive: true });
            await expect(fs.rm("/repo/gone", { force: true })).resolves.toBeUndefined();
            expect(await exists(volume, "/repo/tree")).toBe(false);
        });
        it("lists nested entries and Dirents when readdir is given recursive and withFileTypes", async () => {
            const { fs } = await createOptionFs();
            expect(new Set(await fs.readdir("/repo/tree", { recursive: true }))).toEqual(new Set(["nested", "nested/inner.txt"]));
            const entries = await fs.readdir("/repo/tree", { withFileTypes: true, recursive: true });
            expect(entries.map((entry) => entry.name).includes("inner.txt")).toBe(true);
            expect(entries.every((entry) => typeof entry.isFile() === "boolean")).toBe(true);
        });
        it.each(["readdir", "cp"])("%s preserves symlink-before-parent resolution while descending", async operation => {
            const { fs, volume } = await createOptionFs();
            await mkdirFusePath(volume, "/repo/tree/deep");
            await symlinkFusePath(volume, "/repo/tree/deep", "/repo/link");
            if (operation === "readdir") {
                expect(new Set(await fs.readdir("/repo/link/..", { recursive: true })))
                    .toEqual(new Set(["nested", "nested/inner.txt", "deep"]));
            } else {
                await fs.cp("/repo/link/..", "/repo/copied", { recursive: true });
                expect(await fs.readFile("/repo/copied/nested/inner.txt", "utf8"))
                    .toBe(await fs.readFile("/repo/tree/nested/inner.txt", "utf8"));
            }
        });
        it.each(["/repo/tree", "/repo/tree/copied", "/repo/alias/copied"])("cp refuses its own directory through %s", async destination => {
            const { fs, volume } = await createOptionFs();
            await symlinkFusePath(volume, "/repo/tree", "/repo/alias");
            await expect(fs.cp("/repo/tree", destination, { recursive: true })).rejects.toMatchObject({ code: "EINVAL" });
            expect(await exists(volume, "/repo/tree/copied")).toBe(false);
        });
        it("encodes readdir names with the encoding it was given", async () => {
            const { fs } = await createOptionFs();
            expect(await fs.readdir("/repo/tree", { encoding: "hex" })).toEqual([
                Buffer.from("nested", "utf8").toString("hex")
            ]);
        });
        it("appends rather than truncates when writeFile is given an append flag", async () => {
            const { fs, volume } = await createOptionFs();
            await fs.writeFile("/repo/file.txt", "-appended", { flag: "a", flush: true });
            expect(await readText(volume, "/repo/file.txt")).toBe("hi-appended");
        });
        it("applies the mode writeFile and appendFile were given", async () => {
            const { fs, volume } = await createOptionFs();
            await fs.writeFile("/repo/written.txt", "x", { mode: 0o600 });
            await fs.appendFile("/repo/appended.txt", "x", { mode: 0o640, flag: "a" });
            expect((await statFusePath(volume, "/repo/written.txt")).mode! & 0o777).toBe(0o600);
            expect((await statFusePath(volume, "/repo/appended.txt")).mode! & 0o777).toBe(0o640);
        });
        it("refuses to overwrite when copyFile is given COPYFILE_EXCL", async () => {
            const { fs } = await createOptionFs();
            await fs.copyFile("/repo/file.txt", "/repo/copy.txt");
            expect(await readCode(fs.copyFile("/repo/file.txt", "/repo/copy.txt", fs.constants.COPYFILE_EXCL))).toBe("EEXIST");
        });
        it("copies a tree only when cp is given recursive", async () => {
            const { fs, volume } = await createOptionFs();
            expect(await readCode(fs.cp("/repo/tree", "/repo/plain-copy"))).toBe("EISDIR");
            await fs.cp("/repo/tree", "/repo/deep-copy", { recursive: true });
            expect(await readText(volume, "/repo/deep-copy/nested/inner.txt")).toBe("inner");
            expect(await exists(volume, "/repo/plain-copy")).toBe(false);
        });
        it("cp preserves an existing destination with force false and reports errorOnExist", async () => {
            const { fs } = await createOptionFs();
            await fs.writeFile("/repo/copy.txt", "existing");
            await fs.cp("/repo/file.txt", "/repo/copy.txt", { force: false });
            expect(await fs.readFile("/repo/copy.txt", "utf8")).toBe("existing");
            await expect(fs.cp("/repo/file.txt", "/repo/copy.txt", { force: false, errorOnExist: true })).rejects.toMatchObject({ code: "EEXIST" });
            expect(await fs.readFile("/repo/copy.txt", "utf8")).toBe("existing");
            await fs.cp("/repo/file.txt", "/repo/copy.txt", { force: true });
            expect(await fs.readFile("/repo/copy.txt", "utf8")).toBe("hi");
        });
        it("cp with a filter rejects with a TypeError naming the option", async () => {
            const { fs, volume } = await createOptionFs();
            const before = await snapshotVolume(volume);
            expect(await readRejection(untyped(fs).cp("/repo/tree", "/repo/tree-copy", { recursive: true, filter: () => true }))).toEqual({ name: "TypeError", message: FILTER_MESSAGE });
            expect(await snapshotVolume(volume)).toEqual(before);
        });
        it("proves a filter vanishes from a host call digest", () => {
            const digest = (options: object): string => digestHostCallArguments(["/repo/tree", "/repo/tree-copy", options]);
            expect(digest({ recursive: true, filter: () => true })).toBe(digest({ recursive: true, filter: () => false }));
            expect(digest({ recursive: true, filter: () => true })).toBe(digest({ recursive: true }));
        });
        const SIGNAL_CALLS: Record<string, (fs: ReturnType<typeof untyped>, signal: unknown) => Promise<unknown>> = {
            readFile: (fs, signal) => fs.readFile("/repo/file.txt", { encoding: "utf8", signal }),
            writeFile: (fs, signal) => fs.writeFile("/repo/file.txt", "x", { signal }),
            appendFile: (fs, signal) => fs.appendFile("/repo/file.txt", "x", { signal })
        };
        for (const [operation, call] of Object.entries(SIGNAL_CALLS)) {
            it(`${operation} with a signal rejects with a TypeError naming the option`, async () => {
                const { fs } = await createOptionFs();
                const controller = new AbortController();
                expect(await readRejection(call(untyped(fs), controller.signal))).toEqual({
                    name: "TypeError",
                    message: SIGNAL_MESSAGE(operation)
                });
            });
        }
        it("refuses a signal without waiting for the host's own cancellation", async () => {
            const { fs, volume } = await createOptionFs();
            const before = await snapshotVolume(volume);
            await readRejection(untyped(fs).writeFile("/repo/file.txt", "x", { signal: undefined }));
            expect(await snapshotVolume(volume)).toEqual(before);
        });
        const UNKNOWN_CALLS: Record<string, (fs: ReturnType<typeof untyped>, options: unknown) => Promise<unknown>> = {
            readFile: (fs, options) => fs.readFile("/repo/file.txt", options),
            writeFile: (fs, options) => fs.writeFile("/repo/file.txt", "x", options),
            appendFile: (fs, options) => fs.appendFile("/repo/file.txt", "x", options),
            readdir: (fs, options) => fs.readdir("/repo/tree", options),
            readlink: (fs, options) => fs.readlink("/repo/link.txt", options),
            realpath: (fs, options) => fs.realpath("/repo/file.txt", options),
            mkdir: (fs, options) => fs.mkdir("/repo/made", options),
            mkdtemp: (fs, options) => fs.mkdtemp("/repo/tmp-", options),
            rm: (fs, options) => fs.rm("/repo/tree", options),
            rmdir: (fs, options) => fs.rmdir("/repo/empty", options),
            stat: (fs, options) => fs.stat("/repo/file.txt", options),
            lstat: (fs, options) => fs.lstat("/repo/file.txt", options),
            cp: (fs, options) => fs.cp("/repo/tree", "/repo/tree-copy", options)
        };
        for (const [operation, call] of Object.entries(UNKNOWN_CALLS)) {
            it(`${operation} with an unknown option rejects rather than ignoring it`, async () => {
                const { fs, volume } = await createOptionFs();
                const before = await snapshotVolume(volume);
                expect(await readRejection(call(untyped(fs), { madeUpOption: true }))).toEqual({
                    name: "TypeError",
                    message: UNKNOWN_MESSAGE(operation, "madeUpOption")
                });
                expect(await snapshotVolume(volume)).toEqual(before);
            });
        }
        it("refuses an inherited option key", async () => {
            const { fs } = await createOptionFs();
            expect(await readRejection(untyped(fs).readFile("/repo/file.txt", Object.create({ encoding: "utf8", signal: null })))).toEqual({ name: "TypeError", message: SIGNAL_MESSAGE("readFile") });
        });
        it("refuses a non-enumerable refused option key", async () => {
            const { fs, io } = await createOptionFs();
            const options: Record<string, unknown> = { encoding: "utf8" };
            Object.defineProperty(options, "signal", {
                value: new AbortController().signal,
                enumerable: false
            });
            expect(await readRejection(untyped(fs).readFile("/repo/file.txt", options))).toEqual({
                name: "TypeError",
                message: SIGNAL_MESSAGE("readFile")
            });
            expect(io).not.toHaveBeenCalled();
        });
        for (const operation of ["stat", "lstat"] as const) {
            it(`${operation} with throwIfNoEntry rejects rather than promising undefined`, async () => {
                const { fs, io } = await createOptionFs();
                expect(await readRejection(untyped(fs)[operation]("/repo/file.txt", { throwIfNoEntry: false }))).toEqual({ name: "TypeError", message: THROW_IF_NO_ENTRY_MESSAGE(operation) });
                expect(await readRejection(untyped(fs)[operation]("/repo/file.txt", { throwIfNoEntry: true }))).toEqual({ name: "TypeError", message: THROW_IF_NO_ENTRY_MESSAGE(operation) });
                expect(io).not.toHaveBeenCalled();
            });
        }
    });
    describe("argument validation", () => {
        const MISSING_PATH = "/safejs-argument-validation-missing";
        const reference = nodeFsPromises as unknown as Record<string, (...args: readonly unknown[]) => Promise<unknown>>;
        async function readArgumentError(operation: Promise<unknown>): Promise<{
            name: string;
            code: unknown;
            message: string;
        }> {
            try {
                await operation;
            }
            catch (error) {
                const { name, message } = error as Error;
                return { name, code: (error as NodeJS.ErrnoException).code, message };
            }
            throw new Error("Expected the operation to reject.");
        }
        const PATH_ARGUMENT_CALLS: Record<string, (fs: ReturnType<typeof untyped>, value: unknown) => Promise<unknown>> = {
            path: (fs, value) => fs.stat(value),
            oldPath: (fs, value) => fs.readlink(value),
            prefix: (fs, value) => fs.mkdtemp(value),
            src: (fs, value) => fs.copyFile(value, MISSING_PATH),
            dest: (fs, value) => fs.copyFile(MISSING_PATH, value),
            existingPath: (fs, value) => fs.link(value, MISSING_PATH),
            newPath: (fs, value) => fs.rename(MISSING_PATH, value),
            target: (fs, value) => fs.symlink(value, MISSING_PATH)
        };
        const NON_STRING_PATHS: Record<string, {
            value: unknown;
            received: string;
        }> = {
            "a number": { value: 42, received: "type number (42)" },
            "a negative zero": { value: -0, received: "type number (-0)" },
            "a NaN": { value: NaN, received: "type number (NaN)" },
            "an object": { value: {}, received: "an instance of Object" },
            "a null-prototype object": {
                value: Object.create(null),
                received: "[Object: null prototype] {}"
            },
            "a class instance": { value: new Volume(), received: "an instance of Volume" },
            null: { value: null, received: "null" },
            undefined: { value: undefined, received: "undefined" },
            "a boolean": { value: true, received: "type boolean (true)" },
            "an array": { value: [], received: "an instance of Array" },
            "a function": { value: function received() { }, received: "function received" },
            "a symbol": { value: Symbol("path"), received: "type symbol (Symbol(path))" },
            "a bigint": { value: 10n, received: "type bigint (10n)" }
        };
        describe("paths node rejects by type", () => {
            for (const [argument, call] of Object.entries(PATH_ARGUMENT_CALLS)) {
                it(`pins the SafeJS type error and diagnostic for '${argument}'`, async () => {
                    const { fs } = await createFs();
                    for (const { value, received } of Object.values(NON_STRING_PATHS)) {
                        expect(await readArgumentError(call(untyped(fs), value))).toEqual({
                            name: "TypeError",
                            code: "ERR_INVALID_ARG_TYPE",
                            message: `The "${argument}" argument must be of type string or an instance of Buffer or URL. Received ${received}`
                        });
                        expect(await readArgumentError(call(reference, value))).toMatchObject({
                            name: "TypeError",
                            code: "ERR_INVALID_ARG_TYPE"
                        });
                    }
                });
            }
            for (const [description, { value, received }] of Object.entries(NON_STRING_PATHS)) {
                it(`rejects ${description} path with node's ERR_INVALID_ARG_TYPE`, async () => {
                    const { fs } = await createFs();
                    expect(await readArgumentError(untyped(fs).stat(value))).toEqual({
                        name: "TypeError",
                        code: "ERR_INVALID_ARG_TYPE",
                        message: `The "path" argument must be of type string or an instance of Buffer or URL. Received ${received}`
                    });
                    expect(await readArgumentError(reference.stat(value))).toMatchObject({
                        name: "TypeError",
                        code: "ERR_INVALID_ARG_TYPE"
                    });
                });
            }
            it("blames the argument before resolving it against root", async () => {
                const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT }, "/repo");
                expect(await readArgumentError(untyped(fs).stat(42))).toEqual(await readArgumentError(reference.stat(42)));
            });
            it("blames a bad path ahead of an unsupported Buffer result", async () => {
                const { fs } = await createFs();
                expect(await readArgumentError(untyped(fs).readFile(42))).toEqual(await readArgumentError(reference.readFile(42)));
            });
        });
        describe("paths carrying a NUL byte", () => {
            for (const [argument, call] of Object.entries(PATH_ARGUMENT_CALLS).filter(([argument]) => argument !== "prefix")) {
                it(`pins the SafeJS NUL error and diagnostic for '${argument}'`, async () => {
                    const { fs } = await createFs();
                    const value = `a${NUL_BYTE}b`;
                    expect(await readArgumentError(call(untyped(fs), value))).toEqual({
                        name: "TypeError",
                        code: "ERR_INVALID_ARG_VALUE",
                        message: `The argument '${argument}' must be a string, Uint8Array, or URL without null bytes. Received 'a\\x00b'`
                    });
                    expect(await readArgumentError(call(reference, value))).toMatchObject({
                        name: "TypeError",
                        code: "ERR_INVALID_ARG_VALUE"
                    });
                });
            }
            it.each([undefined, "/repo"])("keeps mkdtemp NUL errors coded with root %s despite the native uncoded-error variant", async (root) => {
                const { fs } = await createFs({}, root);
                const value = `a${NUL_BYTE}b`;
                expect(await readArgumentError(fs.mkdtemp(value))).toEqual({
                    name: "TypeError",
                    code: "ERR_INVALID_ARG_VALUE",
                    message: "The argument 'prefix' must be a string, Uint8Array, or URL without null bytes. Received 'a\\x00b'"
                });
                expect([
                    {
                        name: "TypeError",
                        code: undefined,
                        message: "String.prototype.includes called on null or undefined"
                    },
                    {
                        name: "TypeError",
                        code: "ERR_INVALID_ARG_VALUE",
                        message: expect.stringContaining("The argument 'prefix'")
                    }
                ]).toContainEqual(await readArgumentError(reference.mkdtemp(value)));
            });
            it("carries node's ERR_INVALID_ARG_VALUE with no root set", async () => {
                const { fs } = await createFs();
                expect(await readArgumentError(untyped(fs).stat(`a${NUL_BYTE}b`))).toMatchObject({
                    name: "TypeError",
                    code: "ERR_INVALID_ARG_VALUE"
                });
            });
        });
        it.each([undefined, "/repo"])("rejects every malformed path before backend operations or root probes with root %s", async (root) => {
            const io = vi.fn().mockRejectedValue(new Error("Unexpected filesystem I/O"));
            const fs = makeFsModule({
                root,
                adapter: { ...createMemoryFuseFileSystem(), getattr: io, lookup: io }
            });
            for (const call of Object.values(PATH_ARGUMENT_CALLS)) {
                await expect(call(untyped(fs), 42)).rejects.toMatchObject({
                    name: "TypeError",
                    code: "ERR_INVALID_ARG_TYPE"
                });
                await expect(call(untyped(fs), `a${NUL_BYTE}b`)).rejects.toMatchObject({
                    name: "TypeError",
                    code: "ERR_INVALID_ARG_VALUE"
                });
            }
            expect(io).not.toHaveBeenCalled();
        });
        it("leaves an empty path to node's errno result", async () => {
            const fs = makeFsModule({ adapter: createMemoryFuseFileSystem() });
            await expect(untyped(fs).stat("")).rejects.toMatchObject({ code: "ENOENT" });
        });
        it("refuses throwIfNoEntry consistently with the native filesystem backend", async () => {
            const fs = untyped(makeFsModule({ adapter: createMemoryFuseFileSystem() }));
            for (const operation of ["stat", "lstat"]) {
                const error = await readArgumentError(fs[operation](MISSING_PATH, { throwIfNoEntry: false }));
                expect(error.name).toBe("TypeError");
                expect(error.message).toBe(`fs.${operation} cannot honour the 'throwIfNoEntry' option inside SafeJS; support differs across host runtimes and filesystem implementations, so catch the ENOENT rejection instead.`);
            }
        });
        describe("path forms the sandbox cannot hold", () => {
            const UNSUPPORTED_PATHS: Record<string, {
                value: unknown;
                form: string;
            }> = {
                "a Buffer": { value: Buffer.from("/repo/file.txt"), form: "a Buffer or Uint8Array" },
                "a Uint8Array": {
                    value: new Uint8Array(Buffer.from("/repo/file.txt")),
                    form: "a Buffer or Uint8Array"
                },
                "a file:// URL": { value: pathToFileURL("/repo/file.txt"), form: "a URL" }
            };
            for (const [description, { value, form }] of Object.entries(UNSUPPORTED_PATHS)) {
                it(`rejects ${description} path naming the argument and the reason`, async () => {
                    const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
                    expect(await readRejection(untyped(fs).stat(value))).toEqual({
                        name: "TypeError",
                        message: UNSUPPORTED_PATH_MESSAGE("stat", form, "path")
                    });
                });
            }
            it("names the argument node would have blamed", async () => {
                const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
                expect(await readRejection(untyped(fs).rename("/repo/file.txt", Buffer.from("/repo/moved.txt")))).toEqual({
                    name: "TypeError",
                    message: UNSUPPORTED_PATH_MESSAGE("rename", "a Buffer or Uint8Array", "newPath")
                });
            });
            it("writes nothing when a path form is refused", async () => {
                const { fs, volume } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
                const before = await snapshotVolume(volume);
                await readRejection(untyped(fs).writeFile(Buffer.from("/repo/new.txt"), "x"));
                await readRejection(untyped(fs).mkdir(pathToFileURL("/repo/sub")));
                expect(await snapshotVolume(volume)).toEqual(before);
            });
            it("leaves an integer file descriptor path to node's argument-type error", async () => {
                const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
                expect(await readArgumentError(untyped(fs).readFile(3, "utf8"))).toEqual(await readArgumentError(reference.readFile(3, "utf8")));
            });
        });
    });
    describe("stat and lstat shapes", () => {
        it("exposes node's numeric fields and predicates with no Date fields", async () => {
            const { fs, volume } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
            const stats = await fs.stat("/repo/file.txt");
            const fields = stats as unknown as Record<string, number>;
            expect(Object.keys(stats).sort()).toEqual([...STAT_NUMBER_FIELDS, ...FILE_TYPE_PREDICATES].sort());
            for (const field of STAT_NUMBER_FIELDS) {
                expect(typeof fields[field], field).toBe("number");
                expect(Number.isFinite(fields[field]), field).toBe(true);
            }
            expect(stats).toMatchObject({ size: new TextEncoder().encode(SAMPLE_TEXT).byteLength, nlink: 1 });
            expect(stats.mode & 0o777).toBe((await statFusePath(volume, "/repo/file.txt")).mode! & 0o777);
            for (const dateField of ["atime", "mtime", "ctime", "birthtime"]) {
                expect(Object.hasOwn(stats, dateField), dateField).toBe(false);
            }
        });
        it("returns a plain object the sandbox can hold", async () => {
            const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
            expect(Object.getPrototypeOf(await fs.stat("/repo/file.txt"))).toBe(Object.prototype);
        });
        it("returns node's predicate booleans for a file, a directory, and a symlink", async () => {
            const { fs } = await createFs({ "/repo/file.txt": SAMPLE_TEXT });
            await fs.symlink("./file.txt", "/repo/link.txt");
            const cases = [
                { path: "/repo/file.txt", follow: true, kind: "isFile" },
                { path: "/repo", follow: true, kind: "isDirectory" },
                { path: "/repo/link.txt", follow: true, kind: "isFile" },
                { path: "/repo/link.txt", follow: false, kind: "isSymbolicLink" }
            ];
            for (const { path, follow, kind } of cases) {
                const stats = follow ? await fs.stat(path) : await fs.lstat(path);
                const predicates = stats as unknown as Record<string, () => boolean>;
                for (const predicate of FILE_TYPE_PREDICATES) {
                    expect(predicates[predicate](), `${path} ${predicate} follow=${follow}`).toBe(predicate === kind);
                }
            }
        });
    });
    describe("readdir shapes", () => {
        const tree = {
            "/repo/a.txt": "a",
            "/repo/sub/c.txt": "c",
            "/repo/sub/deep/d.txt": "d"
        };
        it("returns node's names as strings", async () => {
            const { fs } = await createFs(tree);
            expect(new Set(await fs.readdir("/repo"))).toEqual(new Set(["a.txt", "sub"]));
        });
        it("returns name, parentPath, and predicates with withFileTypes", async () => {
            const { fs } = await createFs(tree);
            const entries = await fs.readdir("/repo", { withFileTypes: true });
            const byName = new Map(entries.map((entry) => [entry.name, entry]));
            expect(new Set(byName.keys())).toEqual(new Set(["a.txt", "sub"]));
            expect(Object.keys(byName.get("a.txt") ?? {}).sort()).toEqual([...FILE_TYPE_PREDICATES, "name", "parentPath"].sort());
            expect(byName.get("a.txt")?.parentPath).toBe("/repo");
            expect(byName.get("a.txt")?.isFile()).toBe(true);
            expect(byName.get("a.txt")?.isDirectory()).toBe(false);
            expect(byName.get("sub")?.isDirectory()).toBe(true);
            expect(byName.get("sub")?.isFile()).toBe(false);
        });
        it("returns node's relative paths with recursive", async () => {
            const { fs } = await createFs(tree);
            expect(new Set(await fs.readdir("/repo", { recursive: true }))).toEqual(new Set(["a.txt", "sub", "sub/c.txt", "sub/deep", "sub/deep/d.txt"]));
        });
        it("combines withFileTypes and recursive as node combines them", async () => {
            const { fs } = await createFs(tree);
            const entries = await fs.readdir("/repo", { withFileTypes: true, recursive: true });
            expect(new Set(entries.map((entry) => `${entry.parentPath}|${entry.name}|${entry.isDirectory()}`))).toEqual(new Set([
                "/repo|a.txt|false",
                "/repo|sub|true",
                "/repo/sub|c.txt|false",
                "/repo/sub|deep|true",
                "/repo/sub/deep|d.txt|false"
            ]));
        });
    });
    describe("inside a SafeJS script", () => {
        it("hands a script a file's contents", async () => {
            const { fs } = await createFs({ "/repo/file.txt": "contents" });
            const result = await run(['import * as fs from "fs";', 'return await fs.readFile("/repo/file.txt", "utf8");'].join("\n"), { modules: { fs } });
            expect(result).toMatchObject({ ok: true, returnValue: "contents" });
        });
        it("hands a script stat fields and predicates", async () => {
            const { fs } = await createFs({ "/repo/file.txt": "contents" });
            const result = await run([
                'import * as fs from "fs";',
                'const stats = await fs.stat("/repo/file.txt");',
                "return JSON.stringify(",
                "  Array.of(stats.isFile(), stats.isDirectory(), stats.size, typeof stats.mtimeMs)",
                ");"
            ].join("\n"), { modules: { fs } });
            expect(result).toMatchObject({
                ok: true,
                returnValue: JSON.stringify([true, false, "contents".length, "number"])
            });
        });
        it("hands a script readdir entries", async () => {
            const { fs } = await createFs({ "/repo/a.txt": "a" });
            const result = await run([
                'import * as fs from "fs";',
                'const entries = await fs.readdir("/repo", { withFileTypes: true });',
                "return JSON.stringify(",
                "  Array.of(entries.length, entries[0].name, entries[0].parentPath, entries[0].isFile())",
                ");"
            ].join("\n"), { modules: { fs } });
            expect(result).toMatchObject({
                ok: true,
                returnValue: JSON.stringify([1, "a.txt", "/repo", true])
            });
        });
        it("surfaces the unsupported-capability error as a TypeError a script can catch", async () => {
            const { fs } = await createFs({ "/repo/file.txt": "contents" });
            const result = await run([
                'import * as fs from "fs";',
                "try {",
                '  await fs.readFile("/repo/file.txt");',
                "} catch ({ name, message }) {",
                "  return JSON.stringify(Array.of(name, message));",
                "}"
            ].join("\n"), { modules: { fs } });
            expect(result).toMatchObject({
                ok: true,
                returnValue: JSON.stringify(["TypeError", BUFFER_MESSAGE("readFile")])
            });
        });
        it("hands a script a sandbox-shaped stack headed by node's name and message", async () => {
            const { fs } = await createFs({ "/repo/keep.txt": "" });
            const result = await run([
                'import * as fs from "fs";',
                'const read = async () => await fs.readFile("/repo/missing.txt", "utf8");',
                "try {",
                "  await read();",
                "} catch (error) {",
                "  return error.stack;",
                "}"
            ].join("\n"), { modules: { fs } });
            const [header, ...frames] = ((result as {
                returnValue: string;
            }).returnValue ?? "").split("\n");
            expect(header).toContain("ENOENT");
            expect(header).toContain("/repo/missing.txt");
            expect(frames).toEqual([
                "    at readFile (line 2, column 32)",
                "    at read (line 4, column 9)"
            ]);
        });
        it("copies a tree for a script that asks for recursive", async () => {
            const { fs } = await createFs({ "/repo/d/e/f": "leaf" });
            const result = await run([
                'import * as fs from "fs";',
                'await fs.cp("/repo/d", "/repo/copy", { recursive: true });',
                'return await fs.readFile("/repo/copy/e/f", "utf8");'
            ].join("\n"), { modules: { fs } });
            expect(result).toMatchObject({ ok: true, returnValue: "leaf" });
        });
        it("refuses a script's cp filter and copies nothing", async () => {
            const { fs, volume } = await createFs({ "/repo/d/e/f": "leaf" });
            const result = await run([
                'import * as fs from "fs";',
                "try {",
                '  await fs.cp("/repo/d", "/repo/copy", { recursive: true, filter: () => true });',
                "} catch ({ name, message }) {",
                "  return JSON.stringify(Array.of(name, message));",
                "}"
            ].join("\n"), { modules: { fs } });
            expect(result).toMatchObject({
                ok: true,
                returnValue: JSON.stringify(["TypeError", FILTER_MESSAGE])
            });
            expect(await exists(volume, "/repo/copy")).toBe(false);
        });
        describe("charging a read against the run's budget", () => {
            const STRING_BUDGET = 16;
            const OVERSIZED_CONTENTS = "x".repeat(64);
            const OVERSIZED_NAME = `${"n".repeat(32)}.txt`;
            const READ_SCRIPT = [
                'import * as fs from "fs";',
                'const text = await fs.readFile("/b.txt", "utf8");',
                "return text.length;"
            ].join("\n");
            const UNAWAITED_READ_SCRIPT = [
                'import * as fs from "fs";',
                'fs.readFile("/b.txt", "utf8");',
                "return 0;"
            ].join("\n");
            it("refuses an oversized file before reading it into the sandbox", async () => {
                const { fs, volume } = await createFs({ "/b.txt": OVERSIZED_CONTENTS });
                const read = vi.spyOn(volume, "read");
                await expect(run(READ_SCRIPT, {
                    budget: new Budget({ stringLength: STRING_BUDGET }),
                    modules: { fs }
                })).rejects.toMatchObject({
                    code: "EFBIG"
                });
                expect(read).not.toHaveBeenCalled();
            });
            it("refuses a directory holding more entries than the array budget", async () => {
                const { fs } = await createFs({ "/d/a.txt": "a", "/d/b.txt": "b", "/d/c.txt": "c" });
                await expect(run([
                    'import * as fs from "fs";',
                    'const entries = await fs.readdir("/d", "utf8");',
                    "return entries.length;"
                ].join("\n"), { budget: new Budget({ arrayLength: 2 }), modules: { fs } })).rejects.toMatchObject({
                    name: "SandboxError",
                    code: "budgetExceeded",
                    budget: "arrayLength",
                    current: 3,
                    limit: 2
                });
            });
            it("refuses a directory of dirents larger than the array budget", async () => {
                const { fs } = await createFs({ "/d/a.txt": "a", "/d/b.txt": "b", "/d/c.txt": "c" });
                await expect(run([
                    'import * as fs from "fs";',
                    'const entries = await fs.readdir("/d", { withFileTypes: true });',
                    "return entries.length;"
                ].join("\n"), { budget: new Budget({ arrayLength: 2 }), modules: { fs } })).rejects.toMatchObject({
                    name: "SandboxError",
                    code: "budgetExceeded",
                    budget: "arrayLength",
                    current: 3,
                    limit: 2
                });
            });
            it("refuses an entry name longer than the string budget", async () => {
                const { fs } = await createFs({ [`/d/${OVERSIZED_NAME}`]: "a" });
                await expect(run([
                    'import * as fs from "fs";',
                    'const entries = await fs.readdir("/d", "utf8");',
                    "return entries.length;"
                ].join("\n"), {
                    budget: new Budget({ stringLength: STRING_BUDGET, arrayLength: 4 }),
                    modules: { fs }
                })).rejects.toMatchObject({
                    name: "SandboxError",
                    code: "budgetExceeded",
                    budget: "stringLength",
                    current: OVERSIZED_NAME.length,
                    limit: STRING_BUDGET
                });
            });
            it("lets a script catch the filesystem refusal without reading the file", async () => {
                const { fs, volume } = await createFs({ "/b.txt": OVERSIZED_CONTENTS });
                const read = vi.spyOn(volume, "read");
                await expect(run([
                    'import * as fs from "fs";',
                    "try {",
                    '  await fs.readFile("/b.txt", "utf8");',
                    "} catch (error) {",
                    '  return error.code;',
                    "}",
                    'return "read";'
                ].join("\n"), { budget: new Budget({ stringLength: STRING_BUDGET }), modules: { fs } })).resolves.toMatchObject({
                    ok: true,
                    returnValue: "EFBIG"
                });
                expect(read).not.toHaveBeenCalled();
            });
            it("refuses a file that overruns the data budget", async () => {
                const baseline = new Budget();
                await run(READ_SCRIPT, {
                    budget: baseline,
                    modules: { fs: (await createFs({ "/b.txt": "" })).fs }
                });
                const { fs } = await createFs({ "/b.txt": OVERSIZED_CONTENTS });
                await expect(run(READ_SCRIPT, {
                    budget: new Budget({ dataSize: baseline.peakDataSize }),
                    modules: { fs }
                })).rejects.toMatchObject({
                    name: "SandboxError",
                    code: "budgetExceeded",
                    budget: "dataSize"
                });
            });
            it("reports an unawaited read refusal without reading the contents", async () => {
                const baseline = new Budget();
                await run(UNAWAITED_READ_SCRIPT, {
                    budget: baseline,
                    modules: { fs: (await createFs({ "/b.txt": "" })).fs }
                });
                const { fs, volume, io } = await createFs({ "/b.txt": "x".repeat(baseline.peakDataSize) });
                const read = vi.spyOn(volume, "read");
                await expect(run(UNAWAITED_READ_SCRIPT, {
                    budget: new Budget({ dataSize: baseline.peakDataSize }),
                    modules: { fs }
                })).rejects.toMatchObject({
                    name: "UnhandledRejectionError",
                    reason: { code: "EFBIG" }
                });
                expect(io).toHaveBeenCalled();
                expect(read).not.toHaveBeenCalled();
            });
            it("hands a script a file that fits the measured data budget", async () => {
                const baseline = new Budget();
                await run(READ_SCRIPT, {
                    budget: baseline,
                    modules: { fs: (await createFs({ "/b.txt": "" })).fs }
                });
                const result = await run(READ_SCRIPT, {
                    budget: new Budget({ dataSize: baseline.peakDataSize }),
                    modules: { fs: (await createFs({ "/b.txt": "" })).fs }
                });
                expect(result).toMatchObject({ ok: true, returnValue: 0 });
            });
            it("hands a script a file that fits the same budget", async () => {
                const { fs } = await createFs({ "/s.txt": "fits" });
                const result = await run(['import * as fs from "fs";', 'return await fs.readFile("/s.txt", "utf8");'].join("\n"), { budget: new Budget({ stringLength: STRING_BUDGET }), modules: { fs } });
                expect(result).toMatchObject({ ok: true, returnValue: "fits" });
            });
        });
    });
    describe("mkdir, rm, and rmdir node semantics", () => {
        describe("mode and umask", () => {
            const umask = process.umask();
            const MODE_TRUTH = [
                { mode: 0o777, umask: 0o022, reported: 0o755 },
                { mode: 0o700, umask: 0o022, reported: 0o700 },
                { mode: 0o777, umask: 0o077, reported: 0o700 },
                { mode: 0o700, umask: 0o277, reported: 0o500 }
            ] as const;
            it("clears exactly the umask's bits from the mode node reports back", () => {
                for (const { mode, umask: recorded, reported } of MODE_TRUTH) {
                    expect(mode & ~recorded).toBe(reported);
                }
            });
            it("forwards the mode to mkdir when the umask clears no requested bit", async () => {
                const { fs } = await createFs({ "/repo/keep.txt": "" });
                const mode = 0o777 & ~umask;
                await fs.mkdir("/repo/masked", { mode });
                expect(mode & ~umask).toBe(mode);
                expect((await fs.stat("/repo/masked")).mode & 0o777).toBe(mode);
            });
            it("applies the mode recursive mkdir was given to every directory it creates", async () => {
                const { fs } = await createFs({ "/repo/keep.txt": "" });
                await fs.mkdir("/repo/p/q", { recursive: true, mode: 0o700 });
                expect((await fs.stat("/repo/p")).mode & 0o777).toBe(0o700);
                expect((await fs.stat("/repo/p/q")).mode & 0o777).toBe(0o700);
            });
        });
    });
    describe("writeFile, appendFile, and truncate node semantics", () => {
        describe("effects", () => {
            it("creates the file when writeFile is given no flag", async () => {
                const { fs } = await createFs({ "/repo/keep.txt": "" });
                await fs.writeFile("/repo/new.txt", "written");
                expect(await fs.readFile("/repo/new.txt", "utf8")).toBe("written");
            });
            it("truncates a longer existing file rather than leaving a tail", async () => {
                const { fs } = await createFs({ "/repo/f.txt": "the longer original contents" });
                await fs.writeFile("/repo/f.txt", "short");
                expect(await fs.readFile("/repo/f.txt", "utf8")).toBe("short");
            });
            it("leaves a longer file's tail behind when the flag is r+", async () => {
                const { fs } = await createFs({ "/repo/f.txt": "the longer original contents" });
                await fs.writeFile("/repo/f.txt", "short", { flag: "r+" });
                expect(await fs.readFile("/repo/f.txt", "utf8")).toBe("shortonger original contents");
            });
            it("creates an empty file when writeFile is given an empty string", async () => {
                const { fs } = await createFs({ "/repo/keep.txt": "" });
                await fs.writeFile("/repo/empty.txt", "");
                expect(await fs.readFile("/repo/empty.txt", "utf8")).toBe("");
            });
            it("appends rather than truncates when writeFile's flag is a", async () => {
                const { fs } = await createFs({ "/repo/f.txt": "first" });
                await fs.writeFile("/repo/f.txt", "-second", { flag: "a" });
                expect(await fs.readFile("/repo/f.txt", "utf8")).toBe("first-second");
            });
            it("creates the file when writeFile's flag is a and the path is missing", async () => {
                const { fs } = await createFs({ "/repo/keep.txt": "" });
                await fs.writeFile("/repo/appended.txt", "only", { flag: "a" });
                expect(await fs.readFile("/repo/appended.txt", "utf8")).toBe("only");
            });
            it("leaves an existing file untouched when writeFile's wx rejects", async () => {
                const { fs } = await createFs({ "/repo/f.txt": "original" });
                await expect(fs.writeFile("/repo/f.txt", "next", { flag: "wx" })).rejects.toThrow();
                expect(await fs.readFile("/repo/f.txt", "utf8")).toBe("original");
            });
            it("creates the file when appendFile's path is missing", async () => {
                const { fs } = await createFs({ "/repo/keep.txt": "" });
                await fs.appendFile("/repo/log.txt", "line");
                expect(await fs.readFile("/repo/log.txt", "utf8")).toBe("line");
            });
            it("appends to the file when appendFile's path exists", async () => {
                const { fs } = await createFs({ "/repo/log.txt": "first" });
                await fs.appendFile("/repo/log.txt", "-second");
                expect(await fs.readFile("/repo/log.txt", "utf8")).toBe("first-second");
            });
            it("drops the tail when truncate shrinks a file", async () => {
                const { fs } = await createFs({ "/repo/f.txt": "abcdefghij" });
                await fs.truncate("/repo/f.txt", 4);
                expect(await fs.readFile("/repo/f.txt", "utf8")).toBe("abcd");
            });
            it("fills the grown region with NUL bytes when truncate grows a file", async () => {
                const { fs } = await createFs({ "/repo/f.txt": "abc" });
                await fs.truncate("/repo/f.txt", 6);
                const text = await fs.readFile("/repo/f.txt", "utf8");
                expect(text).toBe(`abc${NUL_BYTE.repeat(3)}`);
                expect([...text].map((character) => character.charCodeAt(0))).toEqual([
                    97, 98, 99, 0, 0, 0
                ]);
            });
            it("empties the file when truncate is given a length of zero", async () => {
                const { fs } = await createFs({ "/repo/f.txt": "abcdef" });
                await fs.truncate("/repo/f.txt", 0);
                expect(await fs.readFile("/repo/f.txt", "utf8")).toBe("");
            });
            it("empties the file when truncate is given no length at all", async () => {
                const { fs } = await createFs({ "/repo/f.txt": "abcdef" });
                await fs.truncate("/repo/f.txt");
                expect(await fs.readFile("/repo/f.txt", "utf8")).toBe("");
            });
        });
        it("applies the mode only when writeFile creates the file", async () => {
            const umask = process.umask();
            const created = 0o600 & ~umask;
            const rewritten = 0o700 & ~umask;
            const { fs } = await createFs({ "/repo/keep.txt": "" });
            expect(rewritten).not.toBe(created);
            await fs.writeFile("/repo/new.txt", "x", { mode: created });
            expect((await fs.stat("/repo/new.txt")).mode & 0o777).toBe(created);
            await fs.writeFile("/repo/new.txt", "y", { mode: rewritten });
            expect(await fs.readFile("/repo/new.txt", "utf8")).toBe("y");
            expect((await fs.stat("/repo/new.txt")).mode & 0o777).toBe(created);
        });
    });
    describe("symlink node semantics", () => {
        describe("lstat does not follow the link", () => {
            it("resolves for a dangling symlink and reports it as a link rather than a file", async () => {
                const { fs, volume } = await createFs({ "/repo/keep.txt": "" });
                await symlinkFusePath(volume, "missing.txt", "/repo/dangling");
                const stats = await fs.lstat("/repo/dangling");
                expect(stats.isSymbolicLink()).toBe(true);
                expect(stats.isFile()).toBe(false);
                expect(stats.isDirectory()).toBe(false);
            });
            it("resolves for a link in a loop", async () => {
                const { fs, volume } = await createFs({ "/repo/keep.txt": "" });
                await createLoop(volume);
                const stats = await fs.lstat("/repo/a");
                expect(stats.isSymbolicLink()).toBe(true);
                expect(stats.isFile()).toBe(false);
            });
            it("reports a symlink to a directory as a link while stat reports a directory", async () => {
                const { fs, volume } = await createFs({ "/repo/keep.txt": "" });
                await mkdirFusePath(volume, "/repo/dir");
                await symlinkFusePath(volume, "dir", "/repo/dirlink");
                expect((await fs.lstat("/repo/dirlink")).isSymbolicLink()).toBe(true);
                expect((await fs.lstat("/repo/dirlink")).isDirectory()).toBe(false);
                expect((await fs.stat("/repo/dirlink")).isDirectory()).toBe(true);
                expect((await fs.stat("/repo/dirlink")).isSymbolicLink()).toBe(false);
            });
        });
        describe("readlink answers with the target exactly as stored", () => {
            it("keeps a relative target relative rather than resolving it", async () => {
                const { fs, volume } = await createFs({ "/repo/keep.txt": "" });
                await symlinkFusePath(volume, "../a/./b.txt", "/repo/rel");
                expect(await fs.readlink("/repo/rel")).toBe("../a/./b.txt");
            });
            it("keeps an unnormalised absolute target unnormalised", async () => {
                const { fs, volume } = await createFs({ "/repo/keep.txt": "" });
                await symlinkFusePath(volume, "/repo/./a/../file.txt", "/repo/abs");
                expect(await fs.readlink("/repo/abs")).toBe("/repo/./a/../file.txt");
            });
            it("keeps the target of a link in a loop", async () => {
                const { fs, volume } = await createFs({ "/repo/keep.txt": "" });
                await createLoop(volume);
                expect(await fs.readlink("/repo/a")).toBe("b");
            });
        });
        describe("realpath resolves the whole chain", () => {
            it("answers the final canonical path for a chain of links", async () => {
                const { fs, volume } = await createFs({ "/repo/file.txt": "contents" });
                await symlinkFusePath(volume, "file.txt", "/repo/link1");
                await symlinkFusePath(volume, "link1", "/repo/link2");
                await symlinkFusePath(volume, "link2", "/repo/link3");
                expect(await fs.realpath("/repo/link3")).toBe("/repo/file.txt");
                expect(await fs.readFile("/repo/link3", "utf8")).toBe("contents");
            });
        });
        describe("symlink", () => {
            it("creates a link to a target that does not exist", async () => {
                const { fs } = await createFs({ "/repo/keep.txt": "" });
                await fs.symlink("nope.txt", "/repo/fresh");
                expect(await fs.readlink("/repo/fresh")).toBe("nope.txt");
                expect((await fs.lstat("/repo/fresh")).isSymbolicLink()).toBe(true);
                expect(await readCode(fs.stat("/repo/fresh"))).toBe("ENOENT");
            });
            it("resolves a link created before its target once the target exists", async () => {
                const { fs } = await createFs({ "/repo/keep.txt": "" });
                await fs.symlink("later.txt", "/repo/eager");
                await fs.writeFile("/repo/later.txt", "arrived");
                expect(await fs.readFile("/repo/eager", "utf8")).toBe("arrived");
            });
        });
        describe("copyFile follows the link", () => {
            it("copies the contents rather than the link", async () => {
                const { fs, volume } = await createFs({ "/repo/file.txt": "contents" });
                await symlinkFusePath(volume, "file.txt", "/repo/link");
                await fs.copyFile("/repo/link", "/repo/copy.txt");
                const copy = await fs.lstat("/repo/copy.txt");
                expect(copy.isSymbolicLink()).toBe(false);
                expect(copy.isFile()).toBe(true);
                expect(await fs.readFile("/repo/copy.txt", "utf8")).toBe("contents");
            });
        });

    });
    describe("copyFile, cp, rename, and link node semantics", () => {
        describe("effects", () => {
            it("does not truncate the source when copyFile copies a file onto itself", async () => {
                const { fs } = await createFs({ "/repo/src": "source" });
                await fs.copyFile("/repo/src", "/repo/src");
                expect(await fs.readFile("/repo/src", "utf8")).toBe("source");
            });
            it("replaces a longer destination's contents entirely rather than leaving a tail", async () => {
                const { fs } = await createFs({ "/repo/src": "ab", "/repo/dest": "longer-destination" });
                await fs.copyFile("/repo/src", "/repo/dest");
                expect(await fs.readFile("/repo/dest", "utf8")).toBe("ab");
            });
            it("copies the whole tree when cp is recursive", async () => {
                const { fs } = await createFs({ "/repo/d/e/f": "leaf", "/repo/d/top": "top" });
                await fs.cp("/repo/d", "/repo/copy", { recursive: true });
                expect(await fs.readFile("/repo/copy/e/f", "utf8")).toBe("leaf");
                expect(await fs.readFile("/repo/copy/top", "utf8")).toBe("top");
            });
            it("leaves the destination holding the source and the source gone when rename overwrites", async () => {
                const { fs, volume } = await createFs({ "/repo/src": "source", "/repo/dest": "dest" });
                await fs.rename("/repo/src", "/repo/dest");
                expect(await fs.readFile("/repo/dest", "utf8")).toBe("source");
                expect(await exists(volume, "/repo/src")).toBe(false);
            });
            it("gives a linked file a second name that sees the same writes", async () => {
                const { fs } = await createFs({ "/repo/src": "one" });
                await fs.link("/repo/src", "/repo/hard");
                await fs.appendFile("/repo/src", "-two");
                expect(await fs.readFile("/repo/src", "utf8")).toBe("one-two");
                expect(await fs.readFile("/repo/hard", "utf8")).toBe("one-two");
                expect((await fs.stat("/repo/src")).nlink).toBe(2);
                expect((await fs.stat("/repo/hard")).nlink).toBe(2);
                expect((await fs.stat("/repo/hard")).ino).toBe((await fs.stat("/repo/src")).ino);
            });
        });
    });

    describe("resume policies", () => {
        const reads = ["readFile", "readdir", "stat", "lstat", "access", "realpath", "readlink"];
        const mutations = [
            "writeFile",
            "appendFile",
            "mkdir",
            "rm",
            "rmdir",
            "copyFile",
            "cp",
            "rename",
            "mkdtemp",
            "truncate",
            "symlink",
            "link",
            "utimes",
            "chmod"
        ];
        it("declares every exported operation", async () => {
            const { fs } = await createFs();
            const operations = Object.entries(fs).filter(([, value]) => typeof value === "function");
            expect(operations.map(([name]) => name).sort()).toEqual([...reads, ...mutations].sort());
            for (const [name, operation] of operations) {
                expect(readHostOperationPolicy(operation as never), name).toBe(reads.includes(name) ? "re-issue" : "read-side-effect");
            }
        });
    });
    describe("root", () => {
        const ROOT = "/repo";
        const TREE = {
            "/repo/file.txt": "contents",
            "/repo/sub/nested.txt": "nested",
            "/outside/secret.txt": "secret"
        };
        it("honours cp's dereference option when root is omitted", async () => {
            const { fs } = await createFs(TREE);
            await fs.cp("/repo/sub", "/repo/copy", { recursive: true, dereference: true });
            expect(await fs.readFile("/repo/copy/nested.txt", "utf8")).toBe("nested");
        });
        it("rejects a root that is not a non-empty string", async () => {
            await expect(createFs(TREE, "")).rejects.toThrow("fs module root must be a non-empty string.");
        });
        describe("resolution", () => {
            it("resolves a relative read against root rather than the process cwd", async () => {
                const { fs } = await createFs(TREE, ROOT);
                expect(await fs.readFile("file.txt", "utf8")).toBe("contents");
                expect(await fs.readFile("./sub/nested.txt", "utf8")).toBe("nested");
            });
            it("resolves a relative write against root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await fs.writeFile("created.txt", "written");
                expect(await readText(volume, "/repo/created.txt")).toBe("written");
            });
            it("allows an absolute path inside root", async () => {
                const { fs } = await createFs(TREE, ROOT);
                expect(await fs.readFile("/repo/file.txt", "utf8")).toBe("contents");
            });
            it("allows root itself", async () => {
                const { fs } = await createFs(TREE, ROOT);
                expect(new Set(await fs.readdir(ROOT))).toEqual(new Set(["file.txt", "sub"]));
                expect(new Set(await fs.readdir("."))).toEqual(new Set(["file.txt", "sub"]));
                expect((await fs.stat(ROOT)).isDirectory()).toBe(true);
                expect(await fs.realpath(ROOT)).toBe(ROOT);
            });
            it("allows a path that walks up but stays inside root", async () => {
                const { fs } = await createFs(TREE, ROOT);
                expect(await fs.readFile("sub/../file.txt", "utf8")).toBe("contents");
            });
            it("allows a path through a symlink that stays inside root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await symlinkFusePath(volume, "/repo/sub", "/repo/link");
                expect(await fs.readFile("/repo/link/nested.txt", "utf8")).toBe("nested");
            });
        });
        describe("denials", () => {
            const cases: Record<string, {
                call: (fs: ReturnType<typeof makeFsModule>) => Promise<unknown>;
                syscall: string;
                path: string;
                dest?: string;
            }> = {
                access: {
                    call: (fs) => fs.access("../outside/secret.txt"),
                    syscall: "access",
                    path: "/outside/secret.txt"
                },
                appendFile: {
                    call: (fs) => fs.appendFile("../outside/secret.txt", "x"),
                    syscall: "open",
                    path: "/outside/secret.txt"
                },
                chmod: {
                    call: (fs) => fs.chmod("../outside/secret.txt", 0o600),
                    syscall: "chmod",
                    path: "/outside/secret.txt"
                },
                copyFile: {
                    call: (fs) => fs.copyFile("file.txt", "../outside/copy.txt"),
                    syscall: "copyfile",
                    path: "/repo/file.txt",
                    dest: "/outside/copy.txt"
                },
                cp: {
                    call: (fs) => fs.cp("file.txt", "../outside/copy.txt"),
                    syscall: "cp",
                    path: "/repo/file.txt",
                    dest: "/outside/copy.txt"
                },
                link: {
                    call: (fs) => fs.link("file.txt", "../outside/hard.txt"),
                    syscall: "link",
                    path: "/repo/file.txt",
                    dest: "/outside/hard.txt"
                },
                lstat: {
                    call: (fs) => fs.lstat("../outside/secret.txt"),
                    syscall: "lstat",
                    path: "/outside/secret.txt"
                },
                mkdir: {
                    call: (fs) => fs.mkdir("../outside/nested"),
                    syscall: "mkdir",
                    path: "/outside/nested"
                },
                mkdtemp: {
                    call: (fs) => fs.mkdtemp("../outside/tmp-"),
                    syscall: "mkdtemp",
                    path: "/outside/tmp-"
                },
                readFile: {
                    call: (fs) => fs.readFile("../outside/secret.txt", "utf8"),
                    syscall: "open",
                    path: "/outside/secret.txt"
                },
                readdir: {
                    call: (fs) => fs.readdir("../outside"),
                    syscall: "scandir",
                    path: "/outside"
                },
                readlink: {
                    call: (fs) => fs.readlink("../outside/link.txt"),
                    syscall: "readlink",
                    path: "/outside/link.txt"
                },
                realpath: {
                    call: (fs) => fs.realpath("../outside/secret.txt"),
                    syscall: "realpath",
                    path: "/outside/secret.txt"
                },
                rename: {
                    call: (fs) => fs.rename("file.txt", "../outside/moved.txt"),
                    syscall: "rename",
                    path: "/repo/file.txt",
                    dest: "/outside/moved.txt"
                },
                rm: {
                    call: (fs) => fs.rm("../outside/secret.txt"),
                    syscall: "lstat",
                    path: "/outside/secret.txt"
                },
                rmdir: {
                    call: (fs) => fs.rmdir("../outside"),
                    syscall: "rmdir",
                    path: "/outside"
                },
                stat: {
                    call: (fs) => fs.stat("../outside/secret.txt"),
                    syscall: "stat",
                    path: "/outside/secret.txt"
                },
                symlink: {
                    call: (fs) => fs.symlink("../outside/secret.txt", "link.txt"),
                    syscall: "symlink",
                    path: "/outside/secret.txt",
                    dest: "/repo/link.txt"
                },
                truncate: {
                    call: (fs) => fs.truncate("../outside/secret.txt", 0),
                    syscall: "open",
                    path: "/outside/secret.txt"
                },
                utimes: {
                    call: (fs) => fs.utimes("../outside/secret.txt", 0, 0),
                    syscall: "utime",
                    path: "/outside/secret.txt"
                },
                writeFile: {
                    call: (fs) => fs.writeFile("../outside/secret.txt", "x"),
                    syscall: "open",
                    path: "/outside/secret.txt"
                }
            };
            for (const [name, { call, syscall, path, dest }] of Object.entries(cases)) {
                it(`${name} rejects a '..' escape with a node-shaped EACCES`, async () => {
                    const { fs } = await createFs(TREE, ROOT);
                    expect(await readDenial(call(fs))).toEqual({
                        code: "EACCES",
                        errno: "EACCES",
                        syscall,
                        path,
                        ...(dest === undefined ? {} : { dest })
                    });
                });
            }
            it("denies an absolute path outside root", async () => {
                const { fs } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.readFile("/outside/secret.txt", "utf8"))).toMatchObject({
                    code: "EACCES",
                    syscall: "open",
                    path: "/outside/secret.txt"
                });
            });
            it("denies a sibling directory sharing root's name prefix", async () => {
                const { fs } = await createFs({ ...TREE, "/repo-other/secret.txt": "secret" }, ROOT);
                expect(await readDenial(fs.readFile("/repo-other/secret.txt", "utf8"))).toMatchObject({
                    code: "EACCES",
                    path: "/repo-other/secret.txt"
                });
            });
            it("denies rename when only the destination escapes root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.rename("/repo/file.txt", "/outside/moved.txt"))).toEqual({
                    code: "EACCES",
                    errno: "EACCES",
                    syscall: "rename",
                    path: "/repo/file.txt",
                    dest: "/outside/moved.txt"
                });
                expect(await readText(volume, "/repo/file.txt")).toBe("contents");
                expect(await exists(volume, "/outside/moved.txt")).toBe(false);
            });
            it("denies cp when only the source escapes root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.cp("/outside", "/repo/stolen", { recursive: true }))).toEqual({
                    code: "EACCES",
                    errno: "EACCES",
                    syscall: "cp",
                    path: "/outside",
                    dest: "/repo/stolen"
                });
                expect(await exists(volume, "/repo/stolen")).toBe(false);
            });
            it("denies cp when only the destination escapes root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.cp("/repo/sub", "/outside/leaked", { recursive: true }))).toEqual({
                    code: "EACCES",
                    errno: "EACCES",
                    syscall: "cp",
                    path: "/repo/sub",
                    dest: "/outside/leaked"
                });
                expect(await exists(volume, "/outside/leaked")).toBe(false);
            });
            it("denies a symlink whose target escapes root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.symlink("/outside", "/repo/link"))).toMatchObject({
                    code: "EACCES",
                    syscall: "symlink",
                    path: "/outside",
                    dest: "/repo/link"
                });
                expect(await exists(volume, "/repo/link")).toBe(false);
            });
            it("writes nothing when a call is denied", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                const before = await snapshotVolume(volume);
                await readDenial(fs.writeFile("../outside/secret.txt", "overwritten"));
                await readDenial(fs.rm("../outside/secret.txt"));
                await readDenial(fs.mkdir("../outside/nested"));
                expect(await snapshotVolume(volume)).toEqual(before);
            });
        });
        describe("symlinks pointing outside root", () => {
            async function createEscapingFs(): ReturnType<typeof createFs> {
                const created = await createFs(TREE, ROOT);
                await symlinkFusePath(created.volume, "/outside", "/repo/dir-link");
                await symlinkFusePath(created.volume, "/outside/secret.txt", "/repo/file-link.txt");
                return created;
            }
            it("denies reading through an escaping symlink", async () => {
                const { fs } = await createEscapingFs();
                expect(await readDenial(fs.readFile("/repo/file-link.txt", "utf8"))).toMatchObject({
                    code: "EACCES",
                    syscall: "open",
                    path: "/repo/file-link.txt"
                });
                expect(await readDenial(fs.readFile("/repo/dir-link/secret.txt", "utf8"))).toMatchObject({
                    code: "EACCES",
                    path: "/repo/dir-link/secret.txt"
                });
            });
            it("denies writing through an escaping symlink", async () => {
                const { fs, volume } = await createEscapingFs();
                expect(await readDenial(fs.writeFile("/repo/file-link.txt", "overwritten"))).toMatchObject({
                    code: "EACCES",
                    syscall: "open",
                    path: "/repo/file-link.txt"
                });
                expect(await readDenial(fs.writeFile("/repo/dir-link/planted.txt", "x"))).toMatchObject({
                    code: "EACCES",
                    path: "/repo/dir-link/planted.txt"
                });
                expect(await readText(volume, "/outside/secret.txt")).toBe("secret");
                expect(await exists(volume, "/outside/planted.txt")).toBe(false);
            });
            it("refuses cp's dereference option, which would copy an escaping link's target inside root", async () => {
                const { fs, volume } = await createEscapingFs();
                await expect(fs.cp("/repo/sub", "/repo/copy", { recursive: true, dereference: true })).rejects.toThrow(DEREFERENCE_MESSAGE);
                expect(await exists(volume, "/repo/copy")).toBe(false);
            });
            it("copies a tree under a root when dereference is off", async () => {
                const { fs } = await createEscapingFs();
                await fs.cp("/repo/sub", "/repo/copy", { recursive: true, dereference: false });
                expect(await fs.readFile("/repo/copy/nested.txt", "utf8")).toBe("nested");
            });
        });
        describe("dangling symlinks pointing outside root", () => {
            const DANGLING = "/repo/bomb";
            const VICTIM = "/outside/pwned.txt";
            async function createDanglingFs(): ReturnType<typeof createFs> {
                const created = await createFs(TREE, ROOT);
                await symlinkFusePath(created.volume, VICTIM, DANGLING);
                return created;
            }
            it("denies writing through a dangling escaping symlink", async () => {
                const { fs, volume } = await createDanglingFs();
                expect(await readDenial(fs.writeFile(DANGLING, "PWNED"))).toMatchObject({
                    code: "EACCES",
                    syscall: "open",
                    path: DANGLING
                });
                expect(await exists(volume, VICTIM)).toBe(false);
            });
            it("denies appending through a dangling escaping symlink", async () => {
                const { fs, volume } = await createDanglingFs();
                expect(await readDenial(fs.appendFile(DANGLING, "PWNED"))).toMatchObject({
                    code: "EACCES",
                    syscall: "open",
                    path: DANGLING
                });
                expect(await exists(volume, VICTIM)).toBe(false);
            });
            it("denies a dangling escaping symlink as a copyFile destination", async () => {
                const { fs, volume } = await createDanglingFs();
                expect(await readDenial(fs.copyFile("/repo/file.txt", DANGLING))).toMatchObject({
                    code: "EACCES",
                    syscall: "copyfile",
                    path: "/repo/file.txt",
                    dest: DANGLING
                });
                expect(await exists(volume, VICTIM)).toBe(false);
            });
            it("denies reading through a dangling escaping symlink", async () => {
                const { fs } = await createDanglingFs();
                expect(await readDenial(fs.readFile(DANGLING, "utf8"))).toMatchObject({
                    code: "EACCES",
                    syscall: "open",
                    path: DANGLING
                });
            });
            it("denies a path descending through a dangling escaping symlink", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await symlinkFusePath(volume, "/outside/nursery", "/repo/dir-bomb");
                expect(await readDenial(fs.writeFile("/repo/dir-bomb/planted.txt", "x"))).toMatchObject({
                    code: "EACCES",
                    syscall: "open",
                    path: "/repo/dir-bomb/planted.txt"
                });
                expect(await exists(volume, "/outside/nursery")).toBe(false);
            });
            it("denies writing through a chain of dangling symlinks that escapes root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await symlinkFusePath(volume, "/repo/hop", DANGLING);
                await symlinkFusePath(volume, VICTIM, "/repo/hop");
                expect(await readDenial(fs.writeFile(DANGLING, "PWNED"))).toMatchObject({
                    code: "EACCES",
                    syscall: "open",
                    path: DANGLING
                });
                expect(await exists(volume, VICTIM)).toBe(false);
            });
        });
        describe("dangling symlinks pointing inside root", () => {
            it("allows writing through a dangling symlink whose target is inside root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await symlinkFusePath(volume, "/repo/later.txt", "/repo/eager");
                await expect(fs.writeFile("/repo/eager", "arrived")).resolves.toBeUndefined();
            });
            it("allows a relative dangling target inside root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await symlinkFusePath(volume, "../later.txt", "/repo/sub/eager");
                await expect(fs.writeFile("/repo/sub/eager", "arrived")).resolves.toBeUndefined();
            });
            it("allows writing through a chain of dangling symlinks inside root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await symlinkFusePath(volume, "/repo/hop", "/repo/eager");
                await symlinkFusePath(volume, "/repo/later.txt", "/repo/hop");
                await expect(fs.writeFile("/repo/eager", "arrived")).resolves.toBeUndefined();
            });
            it("allows reading a dangling symlink's own metadata and target", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await symlinkFusePath(volume, "/repo/missing.txt", "/repo/dangling");
                expect((await fs.lstat("/repo/dangling")).isSymbolicLink()).toBe(true);
                expect(await fs.readlink("/repo/dangling")).toBe("/repo/missing.txt");
                expect(await readCode(fs.stat("/repo/dangling"))).toBe("ENOENT");
            });
        });
        describe("symlink targets", () => {
            it("stores a relative target inside root verbatim", async () => {
                const { fs } = await createFs(TREE, ROOT);
                await fs.symlink("./file.txt", "/repo/link.txt");
                expect(await fs.readlink("/repo/link.txt")).toBe("./file.txt");
                expect(await fs.readFile("/repo/link.txt", "utf8")).toBe("contents");
            });
            it("resolves a relative target against the link's directory, not root", async () => {
                const { fs } = await createFs(TREE, ROOT);
                await fs.symlink("../file.txt", "/repo/sub/link.txt");
                expect(await fs.readlink("/repo/sub/link.txt")).toBe("../file.txt");
                expect(await fs.readFile("/repo/sub/link.txt", "utf8")).toBe("contents");
            });
            it("denies a relative target that escapes root from the link's directory", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.symlink("../../outside/secret.txt", "/repo/sub/link.txt"))).toMatchObject({
                    code: "EACCES",
                    syscall: "symlink",
                    path: "/outside/secret.txt",
                    dest: "/repo/sub/link.txt"
                });
                expect(await exists(volume, "/repo/sub/link.txt")).toBe(false);
            });
        });
        describe("spellings that stay inside root", () => {
            it("allows root spelled with a trailing separator", async () => {
                const { fs } = await createFs(TREE, ROOT);
                expect((await fs.stat(`${ROOT}/`)).isDirectory()).toBe(true);
                expect(await fs.readFile(`${ROOT}/sub/../file.txt`, "utf8")).toBe("contents");
            });
            it("allows '.' and './'", async () => {
                const { fs } = await createFs(TREE, ROOT);
                expect((await fs.stat(".")).isDirectory()).toBe(true);
                expect((await fs.stat("./")).isDirectory()).toBe(true);
            });
            it("refuses traversal outside the retained root even when the final spelling returns inside", async () => {
                const { fs } = await createFs(TREE, ROOT);
                await expect(fs.readFile("sub/../../repo/file.txt", "utf8")).rejects.toMatchObject({ code: "EACCES" });
                await expect(fs.readFile("../repo/file.txt", "utf8")).rejects.toMatchObject({ code: "EACCES" });
            });
            it("allows a relative symlink inside root pointing at another path inside root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await symlinkFusePath(volume, "../file.txt", "/repo/sub/rel-link.txt");
                expect(await fs.readFile("/repo/sub/rel-link.txt", "utf8")).toBe("contents");
                expect(await fs.readlink("/repo/sub/rel-link.txt")).toBe("../file.txt");
            });
            it("allows a path whose intermediate segments do not exist yet", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await fs.mkdir("fresh/deep", { recursive: true });
                await fs.writeFile("fresh/deep/created.txt", "written");
                expect(await readText(volume, "/repo/fresh/deep/created.txt")).toBe("written");
                expect(await fs.readFile("fresh/deep/created.txt", "utf8")).toBe("written");
            });
        });
        describe("escapes a prefix check misses", () => {
            it("denies a bare '..' and '../x'", async () => {
                const { fs } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.readdir(".."))).toMatchObject({
                    code: "EACCES",
                    syscall: "scandir",
                    path: "/"
                });
                expect(await readDenial(fs.readdir("../outside"))).toMatchObject({
                    code: "EACCES",
                    path: "/outside"
                });
            });
            it("denies link when the existing path escapes root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.link("../outside/secret.txt", "hard.txt"))).toEqual({
                    code: "EACCES",
                    errno: "EACCES",
                    syscall: "link",
                    path: "/outside/secret.txt",
                    dest: "/repo/hard.txt"
                });
                expect(await exists(volume, "/repo/hard.txt")).toBe(false);
            });
            it("denies copyFile and rename when only the source escapes root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.copyFile("../outside/secret.txt", "copy.txt"))).toEqual({
                    code: "EACCES",
                    errno: "EACCES",
                    syscall: "copyfile",
                    path: "/outside/secret.txt",
                    dest: "/repo/copy.txt"
                });
                expect(await readDenial(fs.rename("../outside/secret.txt", "moved.txt"))).toEqual({
                    code: "EACCES",
                    errno: "EACCES",
                    syscall: "rename",
                    path: "/outside/secret.txt",
                    dest: "/repo/moved.txt"
                });
                expect(await exists(volume, "/repo/copy.txt")).toBe(false);
                expect(await readText(volume, "/outside/secret.txt")).toBe("secret");
            });
            it("denies mkdtemp when the prefix resolves outside root", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                expect(await readDenial(fs.mkdtemp(".."))).toMatchObject({
                    code: "EACCES",
                    syscall: "mkdtemp",
                    path: "/"
                });
                expect(await readDenial(fs.mkdtemp("../outside/tmp-"))).toMatchObject({
                    code: "EACCES",
                    path: "/outside/tmp-"
                });
                expect(await snapshotVolume(volume)).toEqual(Volume.fromJSON(TREE, "/").toJSON());
            });
            it("denies a path escaping through a symlinked parent directory", async () => {
                const { fs, volume } = await createFs(TREE, ROOT);
                await mkdirFusePath(volume, "/repo/nest", { recursive: true });
                await symlinkFusePath(volume, "/outside", "/repo/nest/parent-link");
                expect(await readDenial(fs.readFile("/repo/nest/parent-link/secret.txt", "utf8"))).toMatchObject({
                    code: "EACCES",
                    syscall: "open",
                    path: "/repo/nest/parent-link/secret.txt"
                });
            });
        });
        describe("paths carrying a NUL byte", () => {
            const NUL_PATH = `${NUL_BYTE}outside/secret.txt`;
            const NUL_PATH_INSPECTED = String.raw `'\x00outside/secret.txt'`;
            const cases: Record<string, {
                call: (fs: ReturnType<typeof makeFsModule>) => Promise<unknown>;
                argument: string;
            }> = {
                access: { call: (fs) => fs.access(NUL_PATH), argument: "path" },
                copyFileSrc: { call: (fs) => fs.copyFile(NUL_PATH, "copy.txt"), argument: "src" },
                copyFileDest: { call: (fs) => fs.copyFile("file.txt", NUL_PATH), argument: "dest" },
                linkExisting: { call: (fs) => fs.link(NUL_PATH, "hard.txt"), argument: "existingPath" },
                linkNew: { call: (fs) => fs.link("file.txt", NUL_PATH), argument: "newPath" },
                mkdtemp: { call: (fs) => fs.mkdtemp(NUL_PATH), argument: "prefix" },
                readFile: { call: (fs) => fs.readFile(NUL_PATH, "utf8"), argument: "path" },
                readlink: { call: (fs) => fs.readlink(NUL_PATH), argument: "oldPath" },
                renameOld: { call: (fs) => fs.rename(NUL_PATH, "moved.txt"), argument: "oldPath" },
                renameNew: { call: (fs) => fs.rename("file.txt", NUL_PATH), argument: "newPath" },
                symlinkTarget: { call: (fs) => fs.symlink(NUL_PATH, "link.txt"), argument: "target" },
                symlinkPath: { call: (fs) => fs.symlink("file.txt", NUL_PATH), argument: "path" },
                writeFile: { call: (fs) => fs.writeFile(NUL_PATH, "x"), argument: "path" }
            };
            for (const [name, { call, argument }] of Object.entries(cases)) {
                it(`${name} rejects with SafeJS ERR_INVALID_ARG_VALUE naming ${argument}`, async () => {
                    const { fs } = await createFs(TREE, ROOT);
                    const operation = call(fs);
                    await expect(operation).rejects.toMatchObject({
                        name: "TypeError",
                        code: "ERR_INVALID_ARG_VALUE"
                    });
                    expect(await readRejection(operation)).toEqual({
                        name: "TypeError",
                        message: `The argument '${argument}' must be a string, Uint8Array, or URL without null bytes. Received ${NUL_PATH_INSPECTED}`
                    });
                });
            }
            it("carries node's ERR_INVALID_ARG_VALUE code", async () => {
                const { fs } = await createFs(TREE, ROOT);
                await expect(fs.readFile(NUL_PATH, "utf8")).rejects.toMatchObject({
                    code: "ERR_INVALID_ARG_VALUE"
                });
            });
            it("blames the argument as written rather than its resolved form", async () => {
                const { fs } = await createFs(TREE, ROOT);
                const { message } = await readRejection(fs.readFile(`sub${NUL_BYTE}nested.txt`, "utf8"));
                expect(message).toContain("Received 'sub\\x00nested.txt'");
                expect(message).not.toContain(ROOT);
            });
        });
        describe("inside a SafeJS script", () => {
            it("hands a script an EACCES it can branch on by code", async () => {
                const { fs } = await createFs(TREE, ROOT);
                const result = await run([
                    'import * as fs from "fs";',
                    "try {",
                    '  await fs.readFile("../outside/secret.txt", "utf8");',
                    "} catch (error) {",
                    "  return JSON.stringify(Array.of(error.code, error.syscall, error.path));",
                    "}"
                ].join("\n"), { modules: { fs } });
                expect(result).toMatchObject({
                    ok: true,
                    returnValue: JSON.stringify(["EACCES", "open", "/outside/secret.txt"])
                });
            });
        });
    });
});

async function createFs(files: Record<string,string> = {}, root?: string) {
 const adapter = await createFuseFixture(Volume.fromJSON(files, '/'));
 return { fs: makeFsModule({adapter, root}), volume: adapter, io: vi.spyOn(adapter, "getattr") };
}
async function createOptionFs() {
 const fixture = await createFs({'/repo/file.txt':'hi', '/repo/tree/nested/inner.txt':'inner'});
 await fixture.fs.symlink('./file.txt','/repo/link.txt');
 await fixture.fs.mkdir('/repo/empty');
 fixture.io.mockClear();
 return fixture;
}
async function exists(volume: FuseFileSystem, path: string) {
 try { await statFusePath(volume, path, { followFinal: false }); return true; }
 catch(error) { if ((error as {code?:string}).code === 'ENOENT') return false; throw error; }
}
async function snapshotVolume(volume: FuseFileSystem) {
 const result: Record<string,string|null> = {};
 const directories=['/'];
 for (const directory of directories) {
  const names=await readFuseDirectory(volume, directory).then(entries => entries.map(entry => new TextDecoder().decode(entry.name)));
  if (!names.length && directory !== '/') result[directory]=null;
  for (const name of names) {
   const path=(directory==='/'?'':directory)+'/'+name;
   if ((await statFusePath(volume, path)).type === "directory") directories.push(path);
   else result[path]=await readText(volume, path);
  }
 }
 return result;
}
async function createLoop(volume: FuseFileSystem) {
 await symlinkFusePath(volume, 'b', '/repo/a'); await symlinkFusePath(volume, 'a', '/repo/b');
}
