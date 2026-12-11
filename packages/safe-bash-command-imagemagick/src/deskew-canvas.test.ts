import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { deskewPlan } from "./deskew.js";
import { runConvertCli, runConvertCliSync } from "./index.js";

it("uses positioned raster bounds and scales the input virtual canvas", () => {
    const plan = deskewPlan({ width: 96, height: 48, hasAlpha: false, virtualCanvas: { width: 120, height: 100, x: 14, y: 11 } }, -Math.atan(1 / 16), { r: 255, g: 255, b: 255, a: 255 });
    expect([plan.width, plan.height, plan.virtualCanvas]).toEqual([100, 56, { width: 125, height: 117, x: 14, y: 3 }]);
});

it.each(["buffered", "retained", "sync"])("matches native positioned PNG deskew geometry and pixels (%s)", async mode => {
    for (const page of ["120x100+14+11", "120x100-14-11", "120x100+0+0"]) {
        const input = readFileSync(new URL(`./fixtures/deskew-canvas-${page}.png`, import.meta.url));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.png", input);
        const args = ["/input.png", "-deskew", "40%", "png:-"];
        const files = new Map([["/input.png", input]]);
        const result = mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const actual = decodeImage(result.stdoutBytes!), expected = decodeImage(readFileSync(new URL(`./fixtures/deskew-canvas-${page}-expected.png`, import.meta.url)));
        expect([actual.width, actual.height, actual.virtualCanvas], page).toEqual([expected.width, expected.height, expected.virtualCanvas]);
        expect(Math.max(...actual.data.map((v, i) => Math.abs(v - expected.data[i]!))), page).toBeLessThanOrEqual(2);
    }
});
