import { createHash } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runConvertCli } from "./index.js";
import fixtures from "./affine-projection-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 AffineTransformImage delegates to +distort AffineProjection.
// Reuse its recorded pixels and bounds, including its non-lossless resampling.
const input = Buffer.from(fixtures.input, "base64");
const keep = new TextEncoder().encode("KEEP");

for (const mode of ["buffered", "retained"] as const) {
    async function run(args: string[], source = input) {
        const files = new Map<string, Uint8Array>([["/in.png", source], ["/out.png", keep]]);
        if (mode === "buffered") {
            const result = await runConvertCli([...args, "/out.png"], files);
            return { ...result, output: files.get("/out.png")! };
        }
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", source);
        await writeFuseFile(filesystem, "/out.png", keep);
        const result = await runConvertCli([...args, "/out.png"], { filesystem, cwd: "/" });
        return { ...result, output: await readFuseFile(filesystem, "/out.png") };
    }

    it.each(fixtures.cases.filter(reference => reference.operator === "+distort"))(`${mode}: transforms $name`, async reference => {
        const result = await run(["/in.png", ...reference.options, "-affine", reference.coefficients, "-transform", "+affine"]);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = decodeImage(result.output);
        expect([output.width, output.height, output.virtualCanvas?.x ?? 0, output.virtualCanvas?.y ?? 0]).toEqual([reference.width, reference.height, reference.x, reference.y]);
        expect(output.data).toEqual(new Uint8Array(Buffer.from(reference.rgba, "base64")));
    });

    it.each([
        ["-affine", "1,0,0,1,0,0", "-transform"],
        ["-affine", "2,0,0,3,8,9", "+affine", "-transform"],
        ["-transform"],
    ])(`${mode}: applies the identity matrix %j`, async (...options) => {
        const reference = fixtures.cases.find(item => item.name === "expanded translation")!;
        const result = await run(["/in.png", ...options]);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = decodeImage(result.output);
        expect([output.width, output.height, output.virtualCanvas?.x ?? 0, output.virtualCanvas?.y ?? 0]).toEqual([21, 17, -1, -1]);
        expect(output.data).toEqual(new Uint8Array(Buffer.from(reference.rgba, "base64")));
    });

    it(`${mode}: scales using the selected viewport and resampling filter`, async () => {
        const reference = fixtures.cases.find(item => item.name === "nonuniform scaling")!;
        const result = await run(["/in.png", "-define", "distort:viewport=19x15+0+0", "-affine", reference.coefficients, "-transform", "+affine"]);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = decodeImage(result.output);
        expect([output.width, output.height, output.virtualCanvas?.x ?? 0, output.virtualCanvas?.y ?? 0]).toEqual([19, 15, 0, 0]);
        expect(output.data).toEqual(new Uint8Array(Buffer.from(reference.rgba, "base64")));
    });

    it(`${mode}: accepts the reported 3x2 RGBA identity input`, async () => {
        const pixels = Buffer.from([10,20,30,255,60,70,80,128,100,110,120,0,150,160,170,64,200,210,220,255,250,240,230,192]);
        const result = await run(["-size", "3x2", "-depth", "8", "rgba:/in.png", "-affine", "1,0,0,1,0,0", "-transform"], pixels);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = decodeImage(result.output);
        expect([output.width, output.height, output.virtualCanvas?.x, output.virtualCanvas?.y]).toEqual([5, 4, -1, -1]);
    });

    it(`${mode}: captures drawing settings in operation order and resets them`, async () => {
        const result = await run(["-size", "12x10", "xc:white", "-fill", "black", "-stroke", "none", "-affine", "1,0,0,1,2,3", "-draw", "point 2,1", "+affine", "-draw", "point 4,4", "-depth", "8"]);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = decodeImage(result.output);
        const gray = output.data.filter((_, index) => index % 4 === 0);
        // Recorded native draw-affine point at (4,4), unchanged by drawing it twice.
        expect(createHash("sha256").update(gray).digest("hex")).toBe("d3afd561cde2fdcdb7e97b434569e230e88521e2e405cfdf2321df29cf0f6f95");
    });

    it.each(["", "1,0,0,1,2", "1,0,0,1,2,3,4", "1,0,0,1,NaN,0", "1,0,0,1,Infinity,0", "1,0,0,0,0,0", "1,2,2,4,0,0", "1,0,0,1,,0"])(`${mode}: rejects invalid affine matrix %s without replacing output`, async matrix => {
        const result = await run(["/in.png", "-affine", matrix, "-transform"]);
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain("affine");
        expect(result.output).toEqual(keep);
    });

    it.each(["1e150,0,0,1e150,0,0", "1e12,0,0,1,0,0", "2,0,0,1,0,0"])(`${mode}: rejects oversized output before allocation %s`, async matrix => {
        const result = await run(["/in.png", "-limit", "width", "32", "-affine", matrix, "-transform"]);
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr.toLowerCase()).toContain("limit");
        expect(result.output).toEqual(keep);
    });
}
