import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";

import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([",1", "x2", "0,1", "1,1", "2e1", "2e-1", "2.5", "2.9,0", "2x3,0", "0x2", "2", "2,0", "2foo"])(`preserves pixels with duplicate count %s: sync`, async count => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const inputs = ["-size", "1x1", "xc:red", "xc:lime", "xc:blue", "xc:white"];

        const args = [...inputs, "-duplicate", count,
            ...(["+append"]), "PNG24:out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(count === "2foo" ? 1 : 0);
        if (count === "2foo") {
            expect(files.has("out.png")).toBe(false);
            await expect(readFuseFile(filesystem, "/out.png")).rejects.toThrow();
            return;
        }
        expect(result.stderr).toBe("");
        const image = decodeImage(files.get("out.png")!);
        const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255], white = [255, 255, 255, 255];
        const repeated = count.startsWith("2") ? (count.endsWith(",0") ? [red, red] : [white, white]) : count === "1,1" ? [green] : [];
        expect([image.width, image.height]).toEqual([4 + repeated.length, 1]);
        expect([...image.data]).toEqual([red, green, blue, white, ...repeated].flat());
    });
