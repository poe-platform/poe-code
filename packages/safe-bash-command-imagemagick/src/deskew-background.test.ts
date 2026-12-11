import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";

// Native PNG24 fixture: three sloping black bars on white, with lime bKGD.
const input = readFileSync(new URL("./fixtures/deskew-background.png", import.meta.url));
it.each(["buffered", "retained", "sync"])("inherits PNG deskew background and honors explicit overrides (%s)", async mode => {
    expect(decodeImage(input).backgroundColor).toEqual({ r: 0, g: 255, b: 0, a: 255 });
    for (const options of [[], ["-background", "white"]]) {
        const files = new Map([["/input.png", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.png", input);
        const args = ["/input.png", ...options, "-deskew", "40%", "png:-"];
        const result = mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = decodeImage(result.stdoutBytes!);
        expect([output.width, output.height]).toEqual([101, 56]);
        expect([...output.data.slice(0, 4)]).toEqual(options.length ? [255, 255, 255, 255] : [0, 255, 0, 255]);
        const expected = decodeImage(readFileSync(new URL(`./fixtures/deskew-background-${options.length ? "white" : "lime"}.png`, import.meta.url)));
        expect(output.data.length).toBe(expected.data.length);
        expect(Math.max(...output.data.map((value, index) => Math.abs(value - expected.data[index]!)))).toBeLessThanOrEqual(2);
    }
});
