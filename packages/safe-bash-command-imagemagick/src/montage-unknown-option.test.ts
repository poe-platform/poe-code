import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

    it.each(["-frobozz", "+frobozz", undefined])(`sync: validates montage option %s before writing output`, async option => {
        const input = await sharp({ create: { width: 2, height: 1, channels: 3, background: "red" } }).png().toBuffer();
        const files = new Map([["a.png", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/a.png", input);
        const args = ["-geometry", "+0+0", ...(option ? [option] : []), "a.png", "sheet.png"];
        const result = runMontageCliSync(args, files);
        if (option) {
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(`unrecognized option '${option}'`);
            expect(files.has("sheet.png")).toBe(false);
            expect((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "a.png", type: "file" }]);
        } else {
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const output = files.get("sheet.png")!;
            const image = decodeImage(output);
            expect([image.width, image.height]).toEqual([2, 1]);
            expect([...image.data]).toEqual([255, 0, 0, 255, 255, 0, 0, 255]);
        }
    });
