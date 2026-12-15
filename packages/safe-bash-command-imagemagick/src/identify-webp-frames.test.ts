import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";

import * as raster from "./image-raster.js";
import { createIdentifyCommand, runIdentifyCliSync } from "./index.js";

// cwebp/webpmux: opaque 2x1 red and blue lossless frames, 70/130 ms.
// Inventory independently recorded with ImageMagick 7.1.2-37.
const animated = "UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAAAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAEAAAAAAEYAAAJWUDhMDwAAAC8BAAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAAAAIIAAAJWUDhMDwAAAC8BAAAABxDR//4HIqL/AQA=";
const pair = Buffer.from(animated, "base64");
const tenFrames = Buffer.concat([pair.subarray(0, 44), ...Array.from({ length: 5 }, () => pair.subarray(44))]);
tenFrames.writeUInt32LE(tenFrames.length - 8, 4);
const inventory = "%s %w %h %n\\n";

for (const fixture of [
    { name: "animated WebP", coder: "webp", encoded: animated, pages: 2, stdout: "0 2 1 2\n1 2 1 2\n" },
    { name: "ten-frame WebP", coder: "webp", encoded: tenFrames.toString("base64"), pages: 10, stdout: Array.from({ length: 10 }, (_, scene) => `${scene} 2 1 10\n`).join("") },
    // The first VP8L chunk from the animation in a standalone RIFF container.
    { name: "static WebP", coder: "webp", encoded: "UklGRhwAAABXRUJQVlA4TA8AAAAvAQAAAAcQ/Y/+ByKi/wEA", pages: 1, stdout: "0 2 1 1\n" },
    // Pillow-generated GIF with three 8x6 frames.
    { name: "animated GIF", coder: "gif", encoded: "R0lGODlhCAAGAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEDAAAh/g1maXJzdCBjb21tZW50ACH5BAQDAAAALAAAAAAIAAYAAAgOAAEIHEiwoMGDCBMODAgAIfkECQcAAQAsAAAAAAgABgCBAIAAAAAAAAAAAAAACA4AAQgcSLCgwYMIEw4MCAAh+QQMCwAAACwAAAAACAAGAIEAAP8AAAAAAAAAAAAIDgABCBxIsKDBgwgTDgwIADs=", pages: 3, stdout: "0 8 6 3\n1 8 6 3\n2 8 6 3\n" }
]) {
    it.each([false, true])(`enumerates ${fixture.name} through the public command (ping=%s)`, async ping => {
        const bytes = new Uint8Array(Buffer.from(fixture.encoded, "base64"));
        const original = bytes.slice(), fs = createMemoryFuseFileSystem(), path = `/input.${fixture.coder}`;
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, path, bytes);
        const pixels = vi.spyOn(raster, "decodeFileImage");
        onTestFinished(() => pixels.mockRestore());
        const command = createIdentifyCommand();
        const identify = async (operand: string, format = inventory) => {
            const argumentValues = createCommandArguments([...(ping ? ["-ping"] : []), "-format", format, operand]);
            let stdout = "", stderr = "";
            const result = await command.execute({
                command: command.name, args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
                signal: new AbortController().signal,
                stdin: (async function* () {
                    for (let offset = 0; offset < bytes.length; offset += 17) yield bytes.subarray(offset, offset + 17);
                })(),
                stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
                stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
            });
            return { ...result, stdout, stderr };
        };
        for (const operand of [path, "-", `${fixture.coder}:-`]) {
            const explicit = await identify(`${operand}[0-${fixture.pages - 1}]`);
            expect(explicit).toEqual({ exitCode: 0, stdout: fixture.stdout, stderr: "" });
            expect(await identify(operand)).toEqual(explicit);
        }
        if (ping) expect(pixels).not.toHaveBeenCalled();
        if (fixture.coder === "webp" && fixture.pages > 1) {
            // Native WebP scenes describe the selected result list, not source pages.
            for (const operand of [path, "-", "webp:-"]) {
                for (const [selector, stdout] of [
                    [`[${fixture.pages - 1}]`, "0 2 1 1\n"],
                    [`[${fixture.pages - 2}-${fixture.pages - 1}]`, "0 2 1 2\n1 2 1 2\n"],
                    ["[1,0]", "0 2 1 2\n1 2 1 2\n"],
                    ["[1,0,1]", "0 2 1 3\n1 2 1 3\n2 2 1 3\n"],
                    ["[-1]", "0 2 1 1\n"],
                    ["[0,0]", "0 2 1 2\n1 2 1 2\n"],
                    ["[0-1]", "0 2 1 2\n1 2 1 2\n"]
                ]) expect(await identify(operand + selector)).toEqual({ exitCode: 0, stdout, stderr: "" });
                const invalid = await identify(`${operand}[${fixture.pages}]`);
                expect(invalid).toMatchObject({ exitCode: 1, stdout: "" });
                expect(invalid.stderr).toContain(`invalid image index ${fixture.pages}`);
                // Pixel and delay lookups must still use the selected source page.
                if (!ping) expect(await identify(`${operand}[1,0,1]`, "%s %[pixel:p{0,0}] %T\\n"))
                    .toEqual({ exitCode: 0, stdout: "0 srgb(0,0,255) 130\n1 srgb(255,0,0) 70\n2 srgb(0,0,255) 130\n", stderr: "" });
            }
        } else if (fixture.coder === "gif") {
            for (const operand of [path, "-", "gif:-"]) {
                expect(await identify(`${operand}[2]`)).toEqual({ exitCode: 0, stdout: "2 8 6 1\n", stderr: "" });
            }
        }
        expect(bytes).toEqual(original);
        expect(await readFuseFile(fs, path)).toEqual(original);
    });
}

it("enumerates unselected WebP frames through the synchronous SDK", () => {
    const bytes = new Uint8Array(Buffer.from(animated, "base64"));
    expect(runIdentifyCliSync(["-ping", "-format", inventory, "/input.webp"], new Map([["/input.webp", bytes]])))
        .toEqual({ exitCode: 0, stdout: "0 2 1 2\n1 2 1 2\n", stderr: "" });
});

it("numbers selected WebP scenes through the synchronous SDK without changing pixel selection", () => {
    expect(runIdentifyCliSync(["+ping", "-format", "%s %[pixel:p{0,0}]\\n", "/input.webp[9,8,9]"], new Map([["/input.webp", tenFrames]])))
        .toEqual({ exitCode: 0, stdout: "0 srgb(0,0,255)\n1 srgb(255,0,0)\n2 srgb(0,0,255)\n", stderr: "" });
});
