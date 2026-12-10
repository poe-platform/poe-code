import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// One red pixel, a red/blue global palette, and optional transparency.
function gif(transparentIndex?: number): Uint8Array {
    return Uint8Array.of(
        71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0,
        255, 0, 0, 0, 0, 255,
        ...(transparentIndex === undefined ? [] : [33, 249, 4, 1, 0, 0, transparentIndex, 0]),
        44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59
    );
}

for (const mode of ["map", "sync", "filesystem"] as const) {
    for (const command of ["identify", "info"] as const) {
        it.each([
            { name: "opaque", transparentIndex: undefined, expected: "PseudoClass sRGB |srgb  4.0|Undefined|True" },
            { name: "transparent", transparentIndex: 0, expected: "PseudoClass sRGB Alpha|srgba 5.0|Blend|False" },
            { name: "unused transparent index", transparentIndex: 1, expected: "PseudoClass sRGB Alpha|srgba 5.0|Blend|True" }
        ])(`${mode} ${command} reports GIF class and alpha for $name`, async ({ transparentIndex, expected }) => {
            const bytes = gif(transparentIndex), files = new Map([["/input.gif", bytes]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/input.gif", bytes);
            const format = "%r|%[channels]|%A|%[opaque]";
            const args = command === "identify" ? ["identify", "-format", format, "/input.gif"]
                : ["/input.gif", "-format", format, "info:"];
            const result = mode === "sync" ? runMagickCliSync(args, files)
                : await runMagickCli(args, mode === "map" ? files : { filesystem:filesystem, cwd: "/" });
            expect(result).toEqual({ exitCode: 0, stderr: "", stdout: expected });
        });
    }
}

for (const mode of ["map", "sync", "filesystem"] as const) {
    for (const command of ["identify", "info"] as const) {
        it(`${mode} ${command} reads alpha per selected GIF frame`, async () => {
            const disabled = gif(0);
            disabled[22] = 0; // Graphic control extension without its transparency flag.
            const bytes = Uint8Array.from([
                ...gif(0).subarray(0, -1), ...gif().subarray(19, -1),
                ...gif(1).subarray(19, -1), ...disabled.subarray(19)
            ]);
            const files = new Map([["/frames.gif", bytes]]), filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/frames.gif", bytes);
            const expected = [
                "PseudoClass sRGB Alpha|srgba 5.0|Blend|False",
                "PseudoClass sRGB |srgb  4.0|Undefined|True",
                "PseudoClass sRGB Alpha|srgba 5.0|Blend|True",
                "PseudoClass sRGB |srgb  4.0|Undefined|True"
            ];
            for (const [page, stdout] of expected.entries()) {
                const path = `/frames.gif[${page}]`, format = "%r|%[channels]|%A|%[opaque]";
                const args = command === "identify" ? ["identify", "-format", format, path]
                    : [path, "-format", format, "info:"];
                const result = mode === "sync" ? runMagickCliSync(args, files)
                    : await runMagickCli(args, mode === "map" ? files : { filesystem:filesystem, cwd: "/" });
                expect(result).toEqual({ exitCode: 0, stderr: "", stdout });
            }
        });
    }
}
