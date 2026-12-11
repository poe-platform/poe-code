import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// 6x4 RGB grid used for native ImageMagick 7.1.2-35 comparisons.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAIAAAAiZtkUAAAAH0lEQVR4nGOUdsmtRgWMf9X80YXucxiiCx18JYwmBADurCHtclsDfQAAAABJRU5ErkJggg==", "base64");
const keep = new TextEncoder().encode("KEEP");

{

    async function run(options: string[]) {

        const files = new Map<string, Uint8Array>([["/in.png", input], ["/out.png", keep]]);

        const args = ["/in.png", "-filter", "point", ...options, "/out.png"];
        let stderr = "";
        const result = runConvertCliSync(args, files);
        stderr += result.stderr;
        return { exitCode: result.exitCode, stderr, output: files.get("/out.png")! };
    }

    it.each(["0", "garbage", "0.01"])(`rejects distort:scale=%s before arbitrary rotation replaces output (sync)`, async scale => {
        const result = await run(["-define", `distort:scale=${scale}`, "-rotate", "30"]);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("distort:scale");
        expect(result.output).toEqual(keep);
    });

    it.each(["0", "garbage"])(`ignores distort:scale=%s for lossless or skipped rotations (sync)`, async scale => {
        for (const angle of ["0", "90", "180", "270", "360", "30<"]) {
            const baseline = await run(["-rotate", angle]);
            const result = await run(["-define", `distort:scale=${scale}`, "-rotate", angle]);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.output).toEqual(baseline.output);
        }
    });

    it(`accepts negative scales and resets before rotation (sync)`, async () => {
        for (const options of [
            ["-define", "distort:scale=-2"],
            ["-define", "distort:scale=garbage", "+define", "distort:scale"],
            ["-define", "distort:scale=garbage", "-define", "distort:scale=1"]
        ]) {
            const result = await run([...options, "-rotate", "30"]);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(decodeImage(result.output).width).toBeGreaterThan(0);
        }
    });

    for (const operator of ["-distort", "+distort", "-deskew"]) {
        const distortion = operator === "-deskew" ? [operator, "40%"] : [operator, "PerspectiveProjection", "1,0,0,0,1,0,0,0"];
        it.each(["0", "-0", "0.0", "broken", ""])(`rejects distort:scale=%s without replacing output (${operator}, sync)`, async scale => {
            const result = await run(["-define", `distort:scale=${scale}`, ...distortion]);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("distort:scale");
            expect(result.output).toEqual(keep);
        });

        it.each(["1", "-1"])(`preserves pixels and geometry with distort:scale=%s (${operator}, sync)`, async scale => {
            const baseline = await run(["-define", "distort:scale=1", ...distortion]);
            const result = await run(["-define", `distort:scale=${scale}`, ...distortion]);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = decodeImage(result.output), expected = decodeImage(baseline.output);
            expect([output.width, output.height, output.virtualCanvas, output.data]).toEqual([expected.width, expected.height, expected.virtualCanvas, expected.data]);
            if (operator === "-distort") {
                expect([output.width, output.height, output.data]).toEqual([6, 4, decodeImage(input).data]);
            }
        });

        it(`resets or replaces an invalid scale before distortion (${operator}, sync)`, async () => {
            for (const reset of [["+define", "distort:scale"], ["-define", "distort:scale=-1"]]) {
                const result = await run(["-define", "distort:scale=broken", ...reset, ...distortion]);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
            }
        });
    }

    it(`ignores an invalid scale when no subsequent distortion uses it (sync)`, async () => {
        for (const preceding of [[], ["-distort", "PerspectiveProjection", "1,0,0,0,1,0,0,0"]]) {
            const result = await run([...preceding, "-define", "distort:scale=broken"]);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
        }
    });

}
