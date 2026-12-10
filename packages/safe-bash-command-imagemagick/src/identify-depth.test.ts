import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixture from "./identify-depth-fixture.json" with { type: "json" };

// Native ImageMagick: 4-bit PNG indices, 8-bit palette samples.
it.each(["sync", "map", "sdk"] as const)("reports indexed PNG depth (%s)", async route => {
    const bytes = Buffer.from(fixture.base64, "base64"), path = "/pal.png";
    const files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    for (const [args, expected] of [
        [[path], "/pal.png PNG 70x46 70x46+0+0 8-bit sRGB 8c 1037B"],
        [["-verbose", path], "  Depth: 4/8-bit\n"],
        [["-format", "%z colors=%k type=%[type]", path], "4 colors=8 type=Palette"]
    ] as const) {
        const result = route === "sync" ? runIdentifyCliSync([...args], files)
            : await runIdentifyCli([...args], route === "map" ? files : { filesystem:filesystem, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toContain(expected);
    }
});
