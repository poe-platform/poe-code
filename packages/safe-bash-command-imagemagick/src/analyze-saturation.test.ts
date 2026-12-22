import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import { analyzeImageSteps } from "./analyze.js";

// Recorded with ImageMagick 7.1.2-35 Q16-HDRI: alpha does not weight HSL saturation.
for (const retained of [false, true]) {
    it.each([0, 32768, 65535])(`analyzes Q16 red with alpha %i (retained=${retained})`, async alpha => {
        const input = Buffer.concat([
            Buffer.from("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
            Buffer.from([255, 255, 0, 0, 0, 0, alpha >> 8, alpha & 255])
        ]);
        const args = ["/a.pam", "-process", "analyze", "-format", "%[filter:saturation.mean]", "info:/out.meta"];
        const files = new Map([["/a.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/a.pam", input);
        const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
        expect(result, result.stderr).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
        expect(Buffer.from(output).toString("hex")).toBe("3635353335");
    });

    it(`averages HSL saturation per image without changing pixels (retained=${retained})`, async () => {
        const files = new Map([["/in.ppm", Buffer.from("P3\n3 1\n255\n255 0 0 128 128 128 255 128 128\n")]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.ppm", files.get("/in.ppm")!);
        const args = ["/in.ppm", "xc:black", "-set", "label", "kept", "-process", "analyze",
            "-format", "%[filter:saturation.mean]|%[label]\n", "-write", "info:/out.meta",
            "-delete", "1", "-depth", "8", "rgba:/out.raw"];
        const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
        expect(result, result.stderr).toMatchObject({ exitCode: 0, stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
        expect(Buffer.from(output).toString()).toBe("43690|kept\n0|kept\n");
        const pixels = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect([...pixels]).toEqual([255, 0, 0, 255, 128, 128, 128, 255, 255, 128, 128, 255]);
    });

    it.each([
        ["xc:red", "-process", "external-module", "info:"],
        ["-process", "analyze", "info:"],
        ["xc:red", "-process"]
    ])(`rejects unsupported or incomplete processing (retained=${retained}): %j`, async (...args) => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, new Map());
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).not.toBe("");
    });
}

it("bounds each analysis chunk and yields before reading more pixels", () => {
    let reads = 0, pixels = 0, turns = 0;
    const steps = analyzeImageSteps({ width: 1026, height: 1 }, 6, function* (position, length) {
        expect(length).toBeLessThanOrEqual(2048);
        expect(position).toBe(pixels * 4);
        reads++;
        pixels += length / 4;
        yield "read";
        const data = Uint8Array.from({ length }, (_, i) => i % 8 === 0 ? 255 : 0);
        return { data };
    });
    let next = steps.next();
    while (!next.done) {
        if (next.value === undefined) { expect(reads).toBe(turns); turns++; }
        next = steps.next();
    }
    expect([reads, turns, pixels, next.value["filter:saturation.mean"]]).toEqual([3, 3, 1026, "32767.5"]);
});

it("uses fractional working samples before rounded pixel planes", () => {
    const steps = analyzeImageSteps({ width: 1, height: 1,
        data: new Uint8Array(4), data16: new Uint16Array(4),
        evaluateSamples: new Float64Array([0.5, 0, 0, 0]) });
    expect(steps.next().done).toBe(false);
    expect(steps.next()).toEqual({ done: true, value: { "filter:saturation.mean": "65535", "filter:brightness.mean": "64.25" } });
});
