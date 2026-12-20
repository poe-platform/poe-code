import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCliSync, runMagickCli } from "./index.js";
import fixtures from "./perspective-filter-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI agree on these complete depth-8 results.
const input = Buffer.from(fixtures.input, "hex");
const outputArgs = ["-depth", "8", "-write", "png32:/out.png", "-write", "rgba:/out.raw",
    "-format", "%wx%h%O:%[colorspace];", "info:/out.meta"];

it.each(fixtures.cases)("matches native perspective filtering: $name", ({ args, rgba, meta, maxChannelError = 0 }) => {
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const result = runConvertCliSync(["/in.pam", ...args, ...outputArgs], files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = decodeImage(files.get("/out.png")!);
    expect([output.width, output.height]).toEqual([4, 3]);
    // Fitted identity/scale coefficients differ at floating-point epsilon from
    // native's high-precision solver. EWA table-bin boundaries amplify this to
    // at most 3/255 in these recorded cases; explicit coefficients stay exact.
    const expected = Buffer.from(rgba, "hex");
    expect(output.data).toHaveLength(expected.length);
    for (let i = 0; i < expected.length; i++) {
        expect(Math.abs(output.data[i]! - expected[i]!)).toBeLessThanOrEqual(maxChannelError);
    }
    expect(files.get("/out.raw")).toEqual(output.data);
    expect(Buffer.from(files.get("/out.meta")!).toString()).toBe(meta);
});

it.each(["projection/warp/Robidoux", "coeff/scale/Triangle"])(
    "preserves filtered pixels and page metadata through retained files: %s", async name => {
        const { args, rgba, meta } = fixtures.cases.find(test => test.name === name)!;
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        const result = await runMagickCli(["/in.pam", ...args, ...outputArgs], { filesystem, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = decodeImage(await readFuseFile(filesystem, "/out.png"));
        expect([output.width, output.height]).toEqual([4, 3]);
        expect(Buffer.from(output.data).toString("hex")).toBe(rgba);
        expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(rgba);
        expect(Buffer.from(await readFuseFile(filesystem, "/out.meta")).toString()).toBe(meta);
    }
);

it("samples best-fit perspective derivatives at the output page origin", () => {
    const args = fixtures.cases.find(test => test.name === "projection/warp/Robidoux")!.args;
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    expect(runConvertCliSync(["/in.pam", ...args.map(arg => arg === "-distort" ? "+distort" : arg),
        "-depth", "8", "png32:/best.png"], files).exitCode).toBe(0);
    const best = decodeImage(files.get("/best.png")!);
    const { x, y } = best.virtualCanvas!;
    const viewport = `${best.width}x${best.height}${x < 0 ? "" : "+"}${x}${y < 0 ? "" : "+"}${y}`;
    expect(runConvertCliSync(["/in.pam", "-define", `distort:viewport=${viewport}`, ...args,
        "-depth", "8", "png32:/viewport.png"], files).exitCode).toBe(0);
    expect(best.data).toEqual(decodeImage(files.get("/viewport.png")!).data);
});

it("bounds perspective filter work without replacing an existing output", () => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map<string, Uint8Array>([["/in.pam", input], ["/out.png", keep]]);
    const result = runConvertCliSync(["/in.pam", "-distort", "PerspectiveProjection",
        "0.000001,0,0,0,0.000001,0,0,0", "/out.png"], files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Distortion sampling area exceeds limit");
    expect(files.get("/out.png")).toEqual(keep);
});
