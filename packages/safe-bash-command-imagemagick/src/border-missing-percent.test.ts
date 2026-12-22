import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import fixtures from "./fixtures/border-missing-percent.json" with { type: "json" };
import { runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["map", "retained"] as const) {
    it.each(fixtures.cases)(`${mode}: matches native 16-bit border output for $name`, async fixture => {
        const input = Buffer.from(fixtures.inputs[fixture.input as keyof typeof fixtures.inputs], "hex");
        const files = new Map([["/input.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.pam", input);

        const result = await runMagickCli(fixture.args, mode === "map" ? files : { filesystem, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const meta = mode === "map" ? files.get("/out.meta")! : await readFuseFile(filesystem, "/out.meta");
        const pixels = mode === "map" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw");
        expect(new TextDecoder().decode(meta)).toBe(fixture.meta);
        expect(createHash("sha256").update(pixels).digest("hex")).toBe(fixture.rgbaSha256);
    });
}

it.each([
    ["20%x", "21 18"], ["20%X", "21 18"], ["x20%", "19 16"],
    ["20%x+1+1", "21 18"], ["x20%+1+1", "19 16"],
    ["13.5%x", "19 16"], ["x21%", "21 18"],
    ["20%", "21 16"], ["20%x20%", "21 16"],
    ["20x0%", "21 12"], ["0x20%", "15 16"],
    ["0%x", "15 12"], ["x0%", "15 12"],
    ["2x", "19 12"], ["x2", "15 16"],
] as const)("sync: resolves border %s without changing complete or integer axes", (geometry, dimensions) => {
    const result = runMagickCliSync(["-size", "15x12", "xc:red", "-border", geometry, "-format", "%w %h", "info:"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: dimensions });
});

for (const mode of ["map", "retained"] as const) {
    it.each(["1000000000000%x", "x1000000000000%"])(`${mode}: rejects oversized border %s and preserves output`, async geometry => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", keep]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out", keep);
        const result = await runMagickCli(["-size", "15x12", "xc:red", "-border", geometry, "rgba:/out"],
            mode === "map" ? files : { filesystem, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("limit");
        expect(mode === "map" ? files.get("/out") : await readFuseFile(filesystem, "/out")).toEqual(keep);
    });
}
