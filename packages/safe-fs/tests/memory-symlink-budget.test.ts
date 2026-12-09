import { symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { statFusePath } from '../src/fs/fuse-runtime.js';
import { describe, expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
describe("Native memory resolution allocation budget", () => {
    it("rejects a large cyclic target before expanding it", async () => {
        const fs = createMemoryFuseFileSystem({ maxPathBytes: 65536, maxPathComponents: 256 });
        onTestFinished(() => fs.destroy());
        const target = `l/${"a/".repeat(100000)}`;
        await expect(symlinkFusePath(fs, target, "/l")).rejects.toMatchObject({ code: "ENAMETOOLONG" });
        await expect(statFusePath(fs, "/l", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    });
    it("bounds cumulative expansions even when each target fits", async () => {
        const fs = createMemoryFuseFileSystem({ maxPathBytes: 65536, maxPathComponents: 256 });
        onTestFinished(() => fs.destroy());
        await symlinkFusePath(fs, `m/${"a/".repeat(128)}`, "/l");
        await symlinkFusePath(fs, `/${"a/".repeat(128)}`, "/m");
        await expect(statFusePath(fs, "/l")).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    });
    it("bounds input splitting and preserves ordinary loop errors", async () => {
        const fs = createMemoryFuseFileSystem({ maxPathBytes: 65536, maxPathComponents: 256 });
        onTestFinished(() => fs.destroy());
        await expect(statFusePath(fs, `/${"./".repeat(32768)}`)).rejects.toMatchObject({ code: "ENAMETOOLONG" });
        await symlinkFusePath(fs, "loop", "/loop");
        await expect(statFusePath(fs, "/loop")).rejects.toMatchObject({ code: "ELOOP" });
        await expect(statFusePath(fs, `/${"./".repeat(32767)}`)).rejects.toMatchObject({ code: "ENAMETOOLONG" });
        expect((await statFusePath(fs, "/".repeat(65536))).type).toBe("directory");
        await expect(statFusePath(fs, "/".repeat(65537))).rejects.toMatchObject({ code: "ENAMETOOLONG" });
        expect((await statFusePath(fs, `/${"./".repeat(256)}`)).type).toBe("directory");
        await expect(statFusePath(fs, `/${"./".repeat(257)}`)).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    });
});
