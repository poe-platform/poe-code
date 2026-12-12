import { createFs, readText } from "../../../../tests/helpers/config-filesystem.js";
import { mkdirFusePath, writeFuseFile, symlinkFusePath, setattrFusePath, statFusePath, type FuseFileSystem } from "@poe-platform/safe-fs/runtime-core";
const bytes = (value: string | Uint8Array) => typeof value === "string" ? new TextEncoder().encode(value) : value;
import { beforeEach, describe, expect, it, vi } from "vitest";
import filesPlugin, { spec as filesPluginSpec } from "./poe-agent-plugin-files.js";
import type { ToolContext } from "../runtime/types.js";
const { execFilePromisifiedMock } = vi.hoisted(() => ({
    execFilePromisifiedMock: vi.fn(async (_file: string, _args: string[], options?: {
        signal?: AbortSignal;
    }) => {
        if (options?.signal?.aborted) {
            const error = new Error("The operation was aborted");
            error.name = "AbortError";
            throw error;
        }
        return {
            stdout: "src/app.ts:1:const value = 1;\n",
            stderr: "",
        };
    }),
}));
vi.mock("node:child_process", async () => {
    const { promisify } = await import("node:util");
    return {
        execFile: Object.assign(vi.fn(), {
            [promisify.custom]: execFilePromisifiedMock,
        }),
    };
});
function createToolContext(signal: AbortSignal): ToolContext {
    return {
        fork: async () => {
            throw new Error("fork is not supported in plugin tests");
        },
        spawn: async () => {
            throw new Error("spawn is not supported in plugin tests");
        },
        signal,
    };
}
type TestTool = {
    name: string;
    call: (args: unknown, ctx: ToolContext) => unknown | Promise<unknown>;
};
async function withObjectPrototypeCode<T>(code: string, callback: () => Promise<T>): Promise<T> {
    const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, "code");
    Object.defineProperty(Object.prototype, "code", {
        configurable: true,
        value: code,
        writable: true
    });
    try {
        return await callback();
    }
    finally {
        if (descriptor) {
            Object.defineProperty(Object.prototype, "code", descriptor);
        }
        else {
            delete (Object.prototype as {
                code?: unknown;
            }).code;
        }
    }
}
async function callTool(tools: TestTool[] | undefined, name: string, args: unknown): Promise<unknown> {
    const tool = tools?.find(candidate => candidate.name === name);
    if (!tool) {
        throw new Error(`Tool not found: ${name}`);
    }
    return tool.call(args, createToolContext(new AbortController().signal));
}
describe("poe-agent-plugin-files", () => {
    beforeEach(() => {
        execFilePromisifiedMock.mockClear();
    });
    it("passes the tool signal to ripgrep", async () => {
        const fs = await createFs({
            "/workspace/project/src/app.ts": "const value = 1;\n",
        });
        const plugin = filesPlugin({
            cwd: "/workspace/project",
            allowedPaths: ["/workspace/project"],
            fs,
        });
        const grepTool = plugin.tools?.find(tool => tool.name === "grep");
        const controller = new AbortController();
        controller.abort(new Error("stop"));
        await expect(grepTool?.call({ pattern: "value", path: "src" }, createToolContext(controller.signal))).rejects.toThrow("stop");
        expect(execFilePromisifiedMock).not.toHaveBeenCalled();
    });
    it("keeps ripgrep isolated across tests", async () => {
        expect(execFilePromisifiedMock).not.toHaveBeenCalled();
        const fs = await createFs({ "/workspace/project/src/app.ts": "const value = 1;\n" });
        const plugin = filesPlugin({ cwd: "/workspace/project", fs });
        await expect(callTool(plugin.tools, "grep", { pattern: "value", path: "src" })).resolves.toBe("./app.ts:const value = 1;");
        expect(execFilePromisifiedMock).not.toHaveBeenCalled();
    });
    it("validates config options with its plugin spec", () => {
        expect(filesPluginSpec.parseOptions({
            cwd: "/workspace/project",
            allowedPaths: ["src", "tests"],
        })).toEqual({
            cwd: "/workspace/project",
            allowedPaths: ["src", "tests"],
        });
        expect(() => filesPluginSpec.parseOptions({ allowedPaths: [1] })).toThrow();
        expect(() => filesPluginSpec.parseOptions({ allowedPaths: [""] })).toThrow("allowedPaths[0] must not be empty");
        expect(() => filesPluginSpec.parseOptions({ allowedPaths: ["   "] })).toThrow("allowedPaths[0] must not be empty");
    });
    it("rejects empty allowed path entries during construction", () => {
        expect(() => filesPlugin({ cwd: "/workspace/project", allowedPaths: [""] })).toThrow("allowedPaths[0] must not be empty");
        expect(() => filesPlugin({ cwd: "/workspace/project", allowedPaths: ["   "] })).toThrow("allowedPaths[0] must not be empty");
    });
    it("supports line-based read_file offset and limit", async () => {
        const fs = await createFs({
            "/workspace/project/notes.md": "zero\none\ntwo\nthree\n",
        });
        const plugin = filesPlugin({
            cwd: "/workspace/project",
            allowedPaths: ["/workspace/project"],
            fs,
        });
        await expect(callTool(plugin.tools, "read_file", {
            path: "notes.md",
            offset: 1,
            limit: 2,
        })).resolves.toBe("one\ntwo\n");
        await expect(callTool(plugin.tools, "read_file", {
            path: "notes.md",
            offset: 3,
        })).resolves.toBe("three\n");
    });
    it("supports edit_file replace_all and overwrite", async () => {
        const fs = await createFs({
            "/workspace/project/app.ts": "const value = 1;\nconst value = 1;\n",
        });
        const plugin = filesPlugin({
            cwd: "/workspace/project",
            allowedPaths: ["/workspace/project"],
            fs,
        });
        await expect(callTool(plugin.tools, "edit_file", {
            command: "str_replace",
            path: "app.ts",
            old_str: "const value = 1;",
            new_str: "const value = 2;",
        })).rejects.toThrow("old_str appears 2 times");
        await expect(callTool(plugin.tools, "edit_file", {
            command: "str_replace",
            path: "app.ts",
            old_str: "const value = 1;",
            new_str: "const value = 2;",
            replace_all: true,
        })).resolves.toBe("Edited file: app.ts");
        await expect(callTool(plugin.tools, "read_file", { path: "app.ts" })).resolves.toBe("const value = 2;\nconst value = 2;\n");
        await expect(callTool(plugin.tools, "edit_file", {
            command: "overwrite",
            path: "app.ts",
            file_text: "export const value = 3;\n",
        })).resolves.toBe("Overwrote file: app.ts");
        await expect(callTool(plugin.tools, "read_file", { path: "app.ts" })).resolves.toBe("export const value = 3;\n");
    });
    it("does not overwrite a file concurrently created during create", async () => {
        const filePath = "/workspace/project/src/new.ts";
        const base = await createFs({});
        let insertConcurrentFile = true;
        const fs: FuseFileSystem = { ...base, async mkdir(...args) {
          const result = await base.mkdir!(...args);
          if (new TextDecoder().decode(args[1]) === "src" && insertConcurrentFile) {
            insertConcurrentFile = false;
            await writeFuseFile(base, filePath, bytes("created by another actor\n"));
          }
          return result;
        } };
        const plugin = filesPlugin({ cwd: "/workspace/project", fs });
        await expect(callTool(plugin.tools, "edit_file", {
            command: "create",
            path: "src/new.ts",
            file_text: "created by agent\n"
        })).rejects.toThrow("File already exists");
        await expect(readText(base, filePath)).resolves.toBe("created by another actor\n");
    });
    it("removes a partially written file when create persistence fails", async () => {
        const filePath = "/workspace/project/src/new.ts";
        const base = await createFs({});
        const fs: FuseFileSystem = { ...base, async write(...args) {
          await base.write!(...args);
          throw new Error("create disk full");
        } };
        const plugin = filesPlugin({ cwd: "/workspace/project", fs });
        await expect(callTool(plugin.tools, "edit_file", {
            command: "create",
            path: "src/new.ts",
            file_text: "created by agent\n"
        })).rejects.toThrow("create disk full");
        await expect(readText(base, filePath)).rejects.toMatchObject({ code: "ENOENT" });
    });
    it("preserves prior content when a str_replace persistence write fails", async () => {
        const filePath = "/workspace/project/src/app.ts";
        const originalContent = "export const value = 'old';\n";
        const nextContent = "export const value = 'new';\n";
        const base = await createFs({ [filePath]: originalContent });
        let temporaryPath: string | undefined;
        const fs: FuseFileSystem = { ...base,
          async create(...args) {
            temporaryPath = `/workspace/project/src/${new TextDecoder().decode(args[1])}`;
            return base.create!(...args);
          },
          async write(...args) {
            expect(new TextDecoder().decode(args[3])).toBe(nextContent);
            await base.write!(args[0], args[1], args[2], bytes("partial"), args[4]);
            throw new Error("write failed");
          }
        };
        const plugin = filesPlugin({ cwd: "/workspace/project", fs });
        await expect(callTool(plugin.tools, "edit_file", {
            command: "str_replace",
            path: "src/app.ts",
            old_str: "'old'",
            new_str: "'new'"
        })).rejects.toThrow("write failed");
        await expect(readText(base, filePath)).resolves.toBe(originalContent);
        expect(temporaryPath).toBeDefined();
        await expect(readText(base, temporaryPath ?? "")).rejects.toMatchObject({
            code: "ENOENT"
        });
    });
    it("cleans failed atomic edit temps that only inherit existing-path codes", async () => {
        const filePath = "/workspace/project/src/app.ts";
        const originalContent = "export const value = 'old';\n";
        const nextContent = "export const value = 'new';\n";
        const base = await createFs({ [filePath]: originalContent });
        let temporaryPath: string | undefined;
        const fs: FuseFileSystem = { ...base,
          async create(...args) {
            temporaryPath = `/workspace/project/src/${new TextDecoder().decode(args[1])}`;
            return base.create!(...args);
          },
          async write(...args) {
            expect(new TextDecoder().decode(args[3])).toBe(nextContent);
            await base.write!(args[0], args[1], args[2], bytes("partial"), args[4]);
            throw new Error("write failed");
          }
        };
        const plugin = filesPlugin({ cwd: "/workspace/project", fs });
        await withObjectPrototypeCode("EEXIST", async () => {
            await expect(callTool(plugin.tools, "edit_file", {
                command: "str_replace",
                path: "src/app.ts",
                old_str: "'old'",
                new_str: "'new'"
            })).rejects.toThrow("write failed");
        });
        await expect(readText(base, filePath)).resolves.toBe(originalContent);
        expect(temporaryPath).toBeDefined();
        await expect(readText(base, temporaryPath ?? "")).rejects.toMatchObject({
            code: "ENOENT"
        });
    });
    it("does not remove a colliding atomic edit temp symlink", async () => {
        const filePath = "/workspace/project/src/app.ts";
        const outsidePath = "/workspace/outside.tmp";
        const originalContent = "export const value = 'old';\n";
        const volume = await createFs({
            [filePath]: originalContent,
            [outsidePath]: "outside-state\n"
        });
        const base = volume;
        let temporaryPath: string | undefined;
        const fs: FuseFileSystem = { ...base, async create(...args) {
          temporaryPath = `/workspace/project/src/${new TextDecoder().decode(args[1])}`;
          const linked = await base.symlink!(args[0], args[1], bytes(outsidePath));
          await base.forget(linked.ino, 1);
          expect(args[2].flag).toBe("wx");
          return base.create!(...args);
        } };
        const plugin = filesPlugin({ cwd: "/workspace/project", fs });
        await expect(callTool(plugin.tools, "edit_file", {
            command: "str_replace",
            path: "src/app.ts",
            old_str: "'old'",
            new_str: "'new'"
        })).rejects.toThrow();
        expect(temporaryPath).toBeDefined();
        expect(await readText(volume, outsidePath)).toBe("outside-state\n");
        expect((await statFusePath(volume, temporaryPath!, { followFinal: false })).type).toBe("symlink");
        await expect(readText(base, filePath)).resolves.toBe(originalContent);
    });
    it("rejects reads and writes through symlinked allowed descendants", async () => {
        const volume = await createFs({
            "/workspace/outside/secret.txt": "outside secret\n"
        });
        await mkdirFusePath(volume, "/workspace/project", { recursive: true });
        await symlinkFusePath(volume, "/workspace/outside", "/workspace/project/linked");
        const fs = volume;
        const plugin = filesPlugin({ cwd: "/workspace/project", fs });
        await expect(callTool(plugin.tools, "read_file", { path: "linked/secret.txt" })).rejects.toThrow("Path may not contain symbolic links");
        await expect(callTool(plugin.tools, "edit_file", {
            command: "overwrite",
            path: "linked/new.txt",
            file_text: "written outside\n"
        })).rejects.toThrow("Path may not contain symbolic links");
        await expect(statFusePath(volume, "/workspace/outside/new.txt")).rejects.toMatchObject({ code: "ENOENT" });
    });
    it("returns image tool results for image files", async () => {
        const volume = await createFs({});
        await mkdirFusePath(volume, "/workspace/project", { recursive: true });
        await writeFuseFile(volume, "/workspace/project/diagram.png", bytes(Buffer.from("png-binary")));
        const fs = volume;
        const plugin = filesPlugin({
            cwd: "/workspace/project",
            allowedPaths: ["/workspace/project"],
            fs,
        });
        await expect(callTool(plugin.tools, "read_file", { path: "diagram.png" })).resolves.toEqual({
            type: "image",
            mimeType: "image/png",
            data: Buffer.from("png-binary").toString("base64"),
        });
    });
    it("returns glob matches sorted by modified time descending", async () => {
        const volume = await createFs({
            "/workspace/project/src/alpha.ts": "export const alpha = 1;\n",
            "/workspace/project/src/beta.ts": "export const beta = 2;\n",
        });
        await setattrFusePath(volume, "/workspace/project/src/alpha.ts", { atimeNs: BigInt(new Date(1000).getTime()) * 1000000n, mtimeNs: BigInt(new Date(1000).getTime()) * 1000000n });
        await setattrFusePath(volume, "/workspace/project/src/beta.ts", { atimeNs: BigInt(new Date(2000).getTime()) * 1000000n, mtimeNs: BigInt(new Date(2000).getTime()) * 1000000n });
        const fs = volume;
        const globFiles = vi.fn(async () => [
            "/workspace/project/src/alpha.ts",
            "/workspace/project/src/beta.ts",
        ]);
        const plugin = filesPlugin({
            cwd: "/workspace/project",
            allowedPaths: ["/workspace/project"],
            fs,
            globFiles,
        });
        await expect(callTool(plugin.tools, "glob", {
            pattern: "**/*.ts",
            path: "src",
        })).resolves.toBe("src/beta.ts\nsrc/alpha.ts");
    });
});
